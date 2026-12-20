import type { Command } from 'commander';
import { dirname } from 'node:path';
import chalk from 'chalk';
import { ensureContextRoot } from '../../lib/context-path.js';
import { error, header, success } from '../../lib/format.js';
import { isAgentSession } from '../../lib/owner-guard-cli.js';
import {
  addCriterion, clearGoal, incidentLine, lessonIncident, moveRating, rateRun, rateableRuns, removeCriterion, setGoal, trendOf, undoLesson, unwatchInsight, useLesson,
  watchInsight, watchView,
} from '../../lib/agents/scorecard-ops.js';
import { NO_CAPS, renderWatchBlock, watchCard } from '../../lib/agents/watch-block.js';
import { ScorecardRefused, activeCriteria, isSuperSubject, readScorecard, resolveScorecard, runKeyFor, startFresh } from '../../lib/agents/scorecard.js';
import { checkRun, draftLesson, spawnScorecardJob, sweepGists } from '../../lib/agents/scorecard-judge.js';
import { recentChatReplies } from '../../lib/agents/scorecard-subjects.js';
import { getAgent } from '../../lib/agents/store.js';
import { sessionMember } from '../../lib/agents/session-member.js';

/** Who is recording the rating (its incident line is labelled with this): the member whose chat,
 *  run or crew this is, else the Super. */
export function recorderOf(contextRoot: string, env: NodeJS.ProcessEnv = process.env): { by: string; byName: string } {
  // The one "which member is this session" resolver (a run, its crew, its chat, its own Super).
  const slug = sessionMember(env, contextRoot)?.slug;
  if (!slug) return { by: 'super', byName: 'Super' };
  let name = '';
  try { name = getAgent(contextRoot, slug)?.title ?? ''; } catch { name = ''; }
  return { by: slug, byName: name.trim() || slug };
}

/**
 * `agents rate` and `agents scorecard …` (plan uye-karnesi C4). Inside an agent session every write
 * but `rate` is refused (the owner sets his lines, goal and lessons himself), and `rate` needs his
 * words (`--quote`). `check` and `draft` are the runner's and the server's detached spawns; from an
 * agent session they run only as the first attempt for that run and note.
 */

function refuse(err: unknown, next?: (code: string) => string | null): void {
  if (err instanceof ScorecardRefused) {
    error(`${err.message} (${err.code})`);
    const step = next?.(err.code);
    if (step) console.error(`  Next: ${step}`);
  } else error((err as Error)?.message ?? String(err));
  process.exitCode = 1;
}

/**
 * What an agent recording his rating does after a refusal (owner 2026-12-03: a member said "there
 * is no rating command" and kept his 1 star in its notes). Every refusal of `rate` from an agent
 * session names the way forward, so a refusal is never read as a missing command. CLI only: the
 * card's own error text stays the owner's plain words.
 */
export function rateNextStep(member: string, code: string): string | null {
  switch (code) {
    case 'rate_needs_owner_words':
      return `copy a piece of his message in THIS conversation into --quote, as he typed it (the proof it was his, never stored; your --note says why), and run it again. No words of his here: ask him to say the rating here.`;
    case 'unknown_run':
    case 'run_not_rateable':
      return `rate ${member} as a whole instead: the same command with --general in place of --run/--chat/--last (same --stars and --quote). Inside ${member}'s own chat, --chat this rates the reply he means. \`dreamcontext agents scorecard show ${member}\` lists what can be rated.`;
    case 'unknown_member':
      return '`dreamcontext agents list` shows the members here (a global member is listed in every project); use its slug.';
    case 'quote_used':
      return 'ask him for a rating of this one in his own words.';
    default:
      return null;
  }
}

function ownerOnly(what: string): boolean {
  if (!isAgentSession()) return false;
  error(`${what} is the owner's step: he does it on the member's Scorecard card. (invalid_args)`);
  process.exitCode = 1;
  return true;
}

/**
 * Who acts on a watch list (plan uye-insight-izleme D7): the owner at his own shell, or, inside an
 * agent session, only the member that session is, on itself. Null after a refusal was printed.
 */
export function watchActor(contextRoot: string, member: string, env: NodeJS.ProcessEnv = process.env): 'owner' | 'member' | null {
  if (!isAgentSession(env)) return 'owner';
  const self = sessionMember(env, contextRoot)?.slug;
  if (self && self === member) return 'member';
  error(`Only ${member} itself binds its insights; the owner binds them on its Overview. (watch_not_yours)`);
  process.exitCode = 1;
  return null;
}

function stars(n: number | null): string {
  return n === null ? '' : '★'.repeat(n) + '☆'.repeat(5 - n);
}

export function registerScorecardCommands(agents: Command): void {
  agents
    .command('rate <member>')
    .description("Rate a member, 1-5 stars, with an optional note that becomes a lesson. Rate one of its finished runs (--run, or --last: its newest; with --quote, the newest one that ended before the quoted words were said), one reply of its chat (--chat), or the member in general, tied to no job (--general). From an agent session it needs --quote with a piece of the owner's message as typed (the proof, never stored; --note says why, in your words), and one quote rates one thing. After the Super asked him about a job (its event line said rate=ask run=<key>), --run <key> takes his answer from this conversation since that ask, so a one-word answer (\"Dört.\") is his words. --judged (agent session, with --quote and --run): the stars are your reading of his correction; on a run he rated himself his stars stay (kept_owner_stars). A note from an agent on a run that already has his note is kept beside it as a correction, never in its place. --move <key> --to <general|chat:<session>#<ms>|<source>::<runId>> moves a rating he gave the wrong job (his own terminal only).")
    .option('--run <key>', 'The run, as `<routine>::<runId>` (from `agents scorecard show`); also a chat or general rating\'s key')
    .option('--last', 'Its newest finished run')
    .option('--chat <session>', 'A reply of its chat: `<sessionId>#<ms>` (from `agents scorecard show`), `<sessionId>` for that chat\'s newest reply, or `this` (inside the member\'s own chat: this conversation\'s newest reply)')
    .option('--general', 'The member in general, not tied to one job')
    .option('--stars <n>', '1 to 5; 0 clears the rating (only from his own terminal, never an agent session)')
    .option('--note <text>', 'What to keep or change: from his terminal his words; from an agent session your short reading of his rating (what happened, why it earned those stars, 1-2 sentences in his language), never his sentence copied unless he dictated it. It becomes one lesson the member follows. Left out, the rating keeps its note; --note "" clears it')
    .option('--quote <words>', "A piece of the owner's message as typed (required from an agent session): the proof it was his, never stored; --note is what stays")
    .option('--judged', "The stars are the Super's reading of his correction, not his number (agent session, with --quote and --run)")
    .option('--incident <text>', 'Your account of what happened (required from an agent session when --note is his own words; optional when the note is your reading): the job, what happened, what the member did not do. Shown labelled as yours; it never counts as his words')
    .option('--job <name>', 'The job a --general rating refers to (repeat for several); required with --incident on --general', (v: string, acc: string[] = []) => [...acc, v])
    .option('--move <key>', 'Move this rating (its key) to what it was really about; needs --to')
    .option('--to <where>', '`general`, a chat reply `chat:<sessionId>#<ms>`, or a run `<source>::<runId>`')
    .option('--json', 'Emit as JSON')
    .action((member: string, opts: { run?: string; last?: boolean; chat?: string; general?: boolean; stars?: string; note?: string; quote?: string; judged?: boolean; incident?: string; job?: string[]; move?: string; to?: string; json?: boolean }) => {
      const root = ensureContextRoot();
      const projectRoot = dirname(root);
      if (opts.move || opts.to) {
        if (ownerOnly('Moving a rating')) return;
        if (!opts.move || !opts.to || opts.stars !== undefined || opts.run || opts.last || opts.chat || opts.general || opts.incident !== undefined || opts.job) {
          error('Give --move <key> --to <general|chat:<session>#<ms>|<source>::<runId>> and nothing else. (invalid_args)');
          process.exitCode = 1;
          return;
        }
        try {
          const r = moveRating(projectRoot, member, opts.move, opts.to);
          if (opts.json) { console.log(JSON.stringify(r, null, 2)); return; }
          success(`Moved ${stars(r.rating.stars)} to ${r.rating.title}.`);
        } catch (err) {
          refuse(err);
        }
        return;
      }
      const n = Number.parseInt(opts.stars ?? '', 10);
      const targets = [opts.run, opts.last, opts.chat, opts.general].filter(Boolean).length;
      if (!Number.isInteger(n) || n < 0 || n > 5 || targets !== 1) {
        error('Give --stars 1-5 (0 clears) and one of --run <key>, --last, --chat <session>[#<ms>] or --general. (invalid_args)');
        process.exitCode = 1;
        return;
      }
      let chat: { sessionId: string; ms?: number } | undefined;
      if (opts.chat === 'this') {
        // A member's own chat (plan serbest-puan): its newest reply in THIS conversation.
        const sid = process.env.CLAUDE_CODE_SESSION_ID || process.env.DREAMCONTEXT_TAB_SESSION || '';
        if (!sid) { error('--chat this works only inside a member\'s chat. (invalid_args)'); process.exitCode = 1; return; }
        chat = { sessionId: sid };
      } else if (opts.chat) {
        const m = /^(?:chat:)?([0-9A-Za-z-]{8,64})(?:#(\d{10,16}))?$/.exec(opts.chat);
        if (!m) { error('--chat is <sessionId>#<ms> or <sessionId>. (invalid_args)'); process.exitCode = 1; return; }
        chat = { sessionId: m[1], ...(m[2] ? { ms: Number(m[2]) } : {}) };
      }
      const agent = isAgentSession();
      if (opts.job && opts.incident === undefined) {
        error('--job names the job of an --incident line: give --incident "<what happened>" with it. (invalid_args)');
        process.exitCode = 1;
        return;
      }
      try {
        const r = rateRun(projectRoot, member, {
          run: opts.run, last: opts.last, ...(chat ? { chat } : {}), ...(opts.general ? { general: true } : {}),
          stars: n === 0 ? null : n, note: opts.note,
          by: agent ? 'session' : 'owner', ...(opts.quote ? { quote: opts.quote } : {}),
          ...(opts.judged ? { judged: true } : {}),
          ...(opts.incident !== undefined ? { incident: { text: opts.incident, ...(opts.job ? { jobs: opts.job } : {}), ...recorderOf(root) } } : {}),
        });
        if (r.draft) spawnScorecardJob({ kind: 'draft', projectRoot, member, run: r.runKey, ...(r.slot ? { slot: r.slot } : {}) });
        if (opts.json) { console.log(JSON.stringify(r, null, 2)); return; }
        const kept = r.keptOwnerStars ? ' · his own stars stay (kept_owner_stars)' : '';
        const lesson = r.draft ? (r.slot ? ' · his words are kept beside his note and becoming a lesson' : ' · its note is becoming a lesson') : '';
        success(r.rating ? `Rated ${r.rating.title} ${stars(r.rating.stars)}${kept}${lesson}.` : 'Rating cleared.');
      } catch (err) {
        refuse(err, agent ? (code) => rateNextStep(member, code) : undefined);
      }
    });

  const sc = agents.command('scorecard').description("A member's scorecard: ratings, the owner's lines, lessons, checks and goal");

  sc.command('show <member>')
    .description('Print the scorecard')
    .option('--json', 'Emit as JSON')
    .action((member: string, opts: { json?: boolean }) => {
      const projectRoot = dirname(ensureContextRoot());
      try {
        const { card, damaged, scope } = readScorecard(projectRoot, member);
        // The Super has no runs of its own (plan super-yildiz D2): its replies and General only.
        const runs = isSuperSubject(member) ? [] : rateableRuns(projectRoot, member, { maxSessions: 20 }).runs;
        if (opts.json) { console.log(JSON.stringify({ card, damaged: damaged ?? null, trend: trendOf(card), runs: runs.map((r) => ({ key: r.key, title: r.title, startedAt: r.startedAt, status: r.status })) }, null, 2)); return; }
        if (damaged) console.log(chalk.yellow(`The scorecard file could not be read; a copy was kept as ${damaged}.`));
        const t = trendOf(card);
        console.log(header(`Scorecard · ${member}`));
        console.log(t.average === null ? '  No ratings yet' : `  ${t.average}★ over the last ${Math.min(10, t.count)} rated runs${t.before !== null ? ` (two weeks ago: ${t.before})` : ''}`);
        const crit = activeCriteria(card);
        if (crit.length) { console.log(chalk.bold('  What good looks like')); for (const c of crit) console.log(`   ${c.id}  ${c.text}`); }
        const lessons = card.lessons.filter((l) => l.status === 'active' || l.status === 'held');
        if (lessons.length) { console.log(chalk.bold('  Learned from your ratings')); for (const l of lessons) {
          console.log(`   ${l.id}  ${l.status === 'held' ? chalk.yellow('[waits] ') : ''}${l.text}`);
          const inc = lessonIncident(card, l);
          if (inc) console.log(chalk.dim(`      What happened, written by ${inc.byName}: ${incidentLine(inc)}`));
        } }
        console.log(chalk.bold('  Recent runs'));
        for (const r of runs) {
          const rating = card.ratings[runKeyFor(scope, r.key)];
          console.log(`   ${r.key}  ${r.title}  ${rating ? stars(rating.stars) : chalk.dim('not rated')}`);
        }
        const other = Object.entries(card.ratings).filter(([, r]) => r?.subject);
        if (other.length) {
          console.log(chalk.bold('  Chat and general'));
          for (const [k, r] of other) console.log(`   ${k}  ${r.subject === 'general' ? 'General' : `Chat · ${r.title}`}  ${stars(r.stars)}`);
        }
        const replies = recentChatReplies(projectRoot, member);
        if (replies.length) {
          console.log(chalk.bold('  Recent chat replies (rate with --chat <key without chat:>)'));
          for (const r of replies) console.log(`   ${r.key}  ${r.title}  ${card.ratings[runKeyFor(scope, r.key)] ? stars(card.ratings[runKeyFor(scope, r.key)].stars) : chalk.dim('not rated')}`);
        }
      } catch (err) {
        refuse(err);
      }
    });

  const criteria = sc.command('criteria').description("The owner's lines of what good work looks like");
  criteria.command('add <member> <text>').description('Add a line').action((member: string, text: string) => {
    if (ownerOnly('Adding a line')) return;
    try { const id = addCriterion(dirname(ensureContextRoot()), member, text); success(`Added ${id}.`); } catch (err) { refuse(err); }
  });
  criteria.command('remove <member> <id>').description('Remove a line').action((member: string, id: string) => {
    if (ownerOnly('Removing a line')) return;
    try { removeCriterion(dirname(ensureContextRoot()), member, id); success(`Removed ${id}.`); } catch (err) { refuse(err); }
  });

  const lesson = sc.command('lesson').description('The lessons his notes became');
  lesson.command('undo <member> <id>').description('Take a lesson out of every later run and chat').action((member: string, id: string) => {
    if (ownerOnly('Undoing a lesson')) return;
    try { undoLesson(dirname(ensureContextRoot()), member, id); success(`Undid ${id}.`); } catch (err) { refuse(err); }
  });
  lesson.command('use <member> <id>').description('Use a lesson that waits for a look').action((member: string, id: string) => {
    if (ownerOnly('Using a lesson that waits')) return;
    try { useLesson(dirname(ensureContextRoot()), member, id); success(`${id} is in use.`); } catch (err) { refuse(err); }
  });

  const goal = sc.command('goal').description("The member's optional goal: one Lab insight");
  goal.command('set <member> <insight>')
    .description('Link a Lab insight as the goal')
    .requiredOption('--target <n>', 'The value to reach')
    .option('--baseline <n>', 'Where it starts (default: its latest value)')
    .action((member: string, insight: string, opts: { target: string; baseline?: string }) => {
      if (ownerOnly('Setting a goal')) return;
      try {
        const g = setGoal(dirname(ensureContextRoot()), member, { insight, target: Number(opts.target), baseline: opts.baseline !== undefined ? Number(opts.baseline) : null });
        success(`Goal: ${insight} from ${g.baseline} to ${g.target}.`);
      } catch (err) { refuse(err); }
    });
  goal.command('clear <member>').description('Remove the goal').action((member: string) => {
    if (ownerOnly('Removing the goal')) return;
    try { clearGoal(dirname(ensureContextRoot()), member); success('Goal removed.'); } catch (err) { refuse(err); }
  });

  // What the member watches (plan uye-insight-izleme C6): secondary Lab insights; the goal keeps its own verbs.
  const ins = agents.command('insights').description('The Lab insights a member watches: their cached values reach every wake of it');
  ins.command('list <member>')
    .description('Its main goal and the insights it watches, with their cached values and sync times')
    .option('--json', 'Machine-readable rows')
    .action((member: string, opts: { json?: boolean }) => {
      try {
        const projectRoot = dirname(ensureContextRoot());
        resolveScorecard(projectRoot, member); // an unknown member says so (never "start it fresh")
        const card = watchCard({ projectRoot, member });
        if (!card) throw new ScorecardRefused('scorecard_unreadable', 409, `${member} has no readable scorecard here: the owner starts it fresh on its Overview.`);
        const view = watchView(projectRoot, card);
        if (opts.json) { console.log(JSON.stringify(view, null, 2)); return; }
        const text = renderWatchBlock(view, { member, caps: NO_CAPS });
        console.log(text || `${member} watches nothing yet.`);
      } catch (err) { refuse(err); }
    });
  ins.command('add <member> <insight>')
    .description("Watch one of this project's Lab insights (create it first with `dreamcontext lab create`). From an agent session: only yourself")
    .action((member: string, insight: string) => {
      try {
        const contextRoot = ensureContextRoot();
        const actor = watchActor(contextRoot, member);
        if (!actor) return;
        const r = watchInsight(dirname(contextRoot), member, insight, actor);
        if (r.alreadyGoal) success(`${insight} is already ${member}'s main goal.`);
        else if (r.unchanged) success(`${member} already watches ${insight}.`);
        else success(`${member} now watches ${insight}: it shows with its value on every wake.`);
      } catch (err) { refuse(err); }
    });
  ins.command('remove <member> <insight>')
    .description('Stop watching one. From an agent session: only one you added yourself')
    .option('--project <key>', "The binding's project key, for one from another project (`insights list --json` shows it)")
    .action((member: string, insight: string, opts: { project?: string }) => {
      try {
        const contextRoot = ensureContextRoot();
        const actor = watchActor(contextRoot, member);
        if (!actor) return;
        const r = unwatchInsight(dirname(contextRoot), member, insight, actor, opts.project ?? null);
        success(r.removed ? `${member} no longer watches ${insight}.` : `${member} was not watching ${insight}.`);
      } catch (err) { refuse(err); }
    });

  sc.command('fresh <member>').description('Move an unreadable scorecard file aside and start fresh').action((member: string) => {
    if (ownerOnly('Starting fresh')) return;
    try {
      const r = startFresh(dirname(ensureContextRoot()), member);
      success(r.movedTo ? `Moved aside as ${r.movedTo}.` : 'Nothing to move: the scorecard reads fine.');
    } catch (err) { refuse(err); }
  });

  // The detached model work (hidden): the runner's check and the rating's lesson draft.
  sc.command('check <member>', { hidden: true })
    .requiredOption('--run <key>', 'The run')
    .action(async (member: string, opts: { run: string }) => {
      try {
        // It reads the run from disk, the same text whoever started it (D11).
        const out = await checkRun(dirname(ensureContextRoot()), member, opts.run, { firstOnly: isAgentSession() });
        console.log(out);
      } catch (err) { refuse(err); }
    });
  sc.command('draft <member>', { hidden: true })
    .requiredOption('--run <key>', 'The run')
    .option('--slot <slot>', "A correction's lesson slot (c:<id>); absent: the note's")
    .action(async (member: string, opts: { run: string; slot?: string }) => {
      try {
        const out = await draftLesson(dirname(ensureContextRoot()), member, opts.run, { firstOnly: isAgentSession(), ...(opts.slot ? { slot: opts.slot } : {}) });
        console.log(out);
      } catch (err) { refuse(err); }
    });
  // His notes with no lesson, read short for an agent's prompt (plan puan-hafiza, rule v3s7civbqy).
  sc.command('gists', { hidden: true })
    .action(async () => {
      try {
        console.log(JSON.stringify(await sweepGists(dirname(ensureContextRoot()))));
      } catch (err) { refuse(err); }
    });
}
