import { Command } from 'commander';
import { registerScorecardCommands } from './agents-scorecard.js';
import { readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import chalk from 'chalk';
import { confirm } from '@inquirer/prompts';
import { ensureContextRoot } from '../../lib/context-path.js';
import { success, error, header, warn } from '../../lib/format.js';
import { setMemberSummary } from '../../lib/agents/member-oneline.js';
import {
  agentUsage,
  createAgent,
  createGlobalAgent,
  getAgent,
  listAgents,
  removeAgent,
  setAgentPlacement,
  setAgentShared,
  updateAgent,
} from '../../lib/agents/store.js';
import { ownerLangOf } from '../../lib/super/owner-lang.js';
import { both } from '../../lib/telegram/both.js';
import type { AgentIdentityPatch, AgentPlacementPatch } from '../../lib/agents/types.js';
import { assertCanSetPhoto, readPhotoFile, removeAgentPhotoFiles, storeAgentPhoto } from '../../lib/agents/photo.js';
import { buildTree, flattenTree } from '../../lib/agents/tree.js';
import { AmendmentRefused, amendMember, assertOwnMember, createRisks, listAmendments, ownerEdit, revertAmendment, traceMemberCreate } from '../../lib/agents/amendments.js';
import { localWriteStamps, memberActorFromEnv, widensAuthority } from '../../lib/agents/instruction-fields.js';
import { quoteCoversChange, quoteHere, quoteTypedHere } from '../../lib/owner-quote.js';
import { describePendingChange, pendingChangeSentence } from '../../lib/agents/pending-change.js';
import { settleApprovalQuestions } from '../../lib/automations/hitl.js';
import { assertOwned, ownerLabel } from '../../lib/agents/owner.js';
import { agentSyncPreview, agentSyncState, confirmAgentSyncHere } from '../../lib/agents/agent-sync.js';
import { writeActiveHere } from '../../lib/agents/active.js';
import { scanOutsideAssignments } from '../../lib/agents/outside-assignments.js';
import { listInboxRows } from '../../lib/owner-inbox.js';
import { findTrace, listAgentHistory, pastWorkViewer, searchAgentHistory, searchPastWork } from '../../lib/agents/history.js';
import { getRunTarget, parsePattern, setAutomationShared } from '../../lib/automations/store.js';
import { effectiveEnvelopeLine } from '../../lib/automations/board-scope.js';
import { levelChatMode } from '../../lib/agents/permission.js';
import { agentBoardView, answerBoardScope } from '../../lib/agents/board-question.js';
import { SOUL_TEMPLATE_IDS, soulTemplate } from '../../lib/agents/soul-templates.js';
import { shareAgent, shareAutomation, unshareAgent, unshareAutomation } from '../../lib/automations/sharing.js';
import {
  approvalFields,
  approveAutomation,
  approvedTarget,
  checkApproval,
  registerProject,
} from '../../lib/automations/registry.js';
import {
  ASK_NOT_A_LEVEL,
  CHOOSABLE_AGENT_AUTONOMY,
  memberLevel,
  AGENT_SELF_ENV,
  APPROVAL_DIFF_FIELDS,
  AutomationError,
  EFFORT_LEVELS,
  createNeedsOwner,
  insideAgentRun,
  memberSuperProcess,
  type AgentAutonomy,
  type EffortLevel,
} from '../../lib/automations/types.js';

/** An `--autonomy` value. Refused inside an agent run: an agent does not set its own level. */
function readAutonomyOption(v: string | undefined): AgentAutonomy | undefined {
  if (v === undefined) return undefined;
  if (insideAgentRun()) {
    throw new AutomationError('An agent cannot change an autonomy level. Ask the owner to set it on the AI Team page.');
  }
  if (v === 'ask') throw new AutomationError(ASK_NOT_A_LEVEL);
  if (!(CHOOSABLE_AGENT_AUTONOMY as readonly string[]).includes(v)) {
    throw new AutomationError(`Invalid autonomy "${v}": expected one of ${CHOOSABLE_AGENT_AUTONOMY.join(', ')}.`);
  }
  return v as AgentAutonomy;
}

/** The env vars a Claude session or an agent run carries. */
const SELF_APPROVAL_ENVS = ['CLAUDECODE', AGENT_SELF_ENV, 'DREAMCONTEXT_AUTOMATION_RUN'] as const;

/** The refusal. It names the page, never a command: a session that reads it
 *  must not be one shell line away from approving the agent itself. */
export const SELF_APPROVAL_REFUSAL =
  'Approving is the owner\'s step, and this is a Claude session or an agent run. He approves it on its card in the chat or on the AI Team page.';

const AMENDED = both({
  tr: {
    removed: 'bir satır çıkarıldı', everywhere: 'her projede', here: 'bu projede',
    waits: (what: string, where: string) => `Talimat değişikliği onayını bekliyor: "${what}" · ${where} · kartı onaylarsan geçerli olur`,
    done: (what: string, where: string) => `Talimatım güncellendi: "${what}" · ${where} · yanlışsa "geri al" de`,
  },
  en: {
    removed: 'a line was removed', everywhere: 'in every project', here: 'in this project',
    waits: (what: string, where: string) => `A change to my instructions waits for your approval: "${what}" · ${where} · it applies once you approve the card`,
    done: (what: string, where: string) => `My instructions were updated: "${what}" · ${where} · if it is wrong, say "undo"`,
  },
});

/** The receipt line of a member's change to its own instruction (D8), in his language. */
export function amendedReceipt(contextRoot: string, slug: string, a: { changes: { before: string; after: string }[]; waits?: true }): string {
  const W = AMENDED[ownerLangOf({ root: contextRoot, id: 'main' })];
  const had = new Set(a.changes.flatMap((c) => c.before.split('\n').map((l) => l.trim())));
  const first = a.changes.flatMap((c) => c.after.split('\n').map((l) => l.trim())).find((l) => l && !had.has(l)) ?? '';
  const what = first.length > 80 ? `${first.slice(0, 79)}…` : first || W.removed;
  const where = getAgent(contextRoot, slug)?.scope === 'global' ? W.everywhere : W.here;
  return a.waits ? W.waits(what, where) : W.done(what, where);
}

/**
 * A guard against ACCIDENTAL self-approval — not a security boundary (a session
 * with full permissions can still reach the approve route or the registry
 * file). Refuses, with or without `-y`, when the shell is a Claude session or an
 * agent run. Returns true when it refused, so the caller returns without acting.
 */
export function refuseSelfApproval(env: NodeJS.ProcessEnv): boolean {
  if (!SELF_APPROVAL_ENVS.some((k) => env[k] !== undefined)) return false;
  error(SELF_APPROVAL_REFUSAL);
  process.exitCode = 1;
  return true;
}

/** True in a Claude session or an agent run: every shell that may not approve. */
export function inSession(env: NodeJS.ProcessEnv = process.env): boolean {
  return SELF_APPROVAL_ENVS.some((k) => env[k] !== undefined);
}

/** What a session's or an agent's hashed edit says about itself (plan-r10 1e). It is no refusal any
 *  more: the edit goes through `team amend`'s checks (risk filter, size caps, trace, `agents revert`)
 *  and stamps when it is clean and narrows nothing; otherwise it waits for the owner's one card. */
export const SESSION_EDIT_REFUSAL =
  'Saved through the AI Team\'s amendment door: it is traced (`dreamcontext agents amendments <slug>`) and the owner can take it back. Made on this Mac, so it stays approved; only risky text from a background run (a new address, a command, a secret path, a hidden character) waits for his one approval card.';

/** True when `patch` changes something the approval hash covers. */
function touchesHash(patch: AgentIdentityPatch): boolean {
  return Object.keys(patch).some((k) => k !== 'title' && k !== 'photo');
}

function fail(err: unknown): void {
  error(err instanceof AutomationError ? err.message : ((err as Error).message ?? String(err)));
  process.exitCode = 1;
}

function readEffort(v: string | undefined): EffortLevel | null | undefined {
  if (v === undefined) return undefined;
  if (v === '' || v === 'none') return null;
  if ((EFFORT_LEVELS as readonly string[]).includes(v)) return v as EffortLevel;
  throw new AutomationError(`Invalid --effort "${v}": expected one of ${EFFORT_LEVELS.join(', ')}.`);
}

interface SoulOptions {
  soul?: string;
  soulFile?: string;
  soulTemplate?: string;
}

const SOUL_TEMPLATE_LIST = SOUL_TEMPLATE_IDS.join(', ');

/**
 * The soul from `--soul`, `--soul-file` or `--soul-template` (at most one), or
 * undefined when none is given. A template only fills the text: nothing records
 * which one it was. The store validates the text itself.
 */
export function resolveSoulOption(opts: SoulOptions): string | undefined {
  const given = [opts.soul, opts.soulFile, opts.soulTemplate].filter((v) => v !== undefined);
  if (given.length > 1) throw new AutomationError('Use only one of --soul, --soul-file and --soul-template.');
  if (opts.soul !== undefined) return opts.soul;
  if (opts.soulFile !== undefined) {
    try {
      return readFileSync(opts.soulFile, 'utf-8');
    } catch (err) {
      throw new AutomationError(`Could not read --soul-file "${opts.soulFile}": ${(err as Error).message}`);
    }
  }
  if (opts.soulTemplate !== undefined) {
    const t = soulTemplate(opts.soulTemplate);
    if (!t) throw new AutomationError(`Unknown soul template "${opts.soulTemplate}". Use one of: ${SOUL_TEMPLATE_LIST}.`);
    return t.text;
  }
  return undefined;
}

function verdicts(root: string, slug: string): { chat: boolean; run: boolean; readOnlyOwner: string | null; waits: string | null } | null {
  const target = getRunTarget(root, slug, 'agent');
  if (!target) return null;
  const projectRoot = dirname(root);
  // The same question the screen and every run ask (`approvedTarget`).
  const view = approvedTarget(projectRoot, target, undefined, 'run');
  const run = view.verdict;
  const waiting = view.pending !== null || (!run.approved && run.reason === 'manifest-changed');
  return {
    chat: approvedTarget(projectRoot, target, undefined, 'identity').verdict.approved,
    run: run.approved,
    waits: waiting ? pendingChangeSentence(describePendingChange(root, target, view.pending !== null)) : null,
    // Someone else's agent: read-only here, never "needs approval" (B1-4).
    readOnlyOwner: !run.approved && run.reason === 'not_owner' ? run.owner : null,
  };
}

export function registerAgentsCommand(program: Command): void {
  const agents = program
    .command('agents')
    .description('Agents — who does the work: a prompt, a model, a home board. Automations and tasks pick one');

  agents
    .command('list')
    .description('List every agent, with whether it may chat and whether it may run on this machine')
    .option('--json', 'Emit as JSON')
    .option('--tree', 'Draw the team as a tree: who reports to whom, and each lead\'s team')
    .action((opts: { json?: boolean; tree?: boolean }) => {
      const root = ensureContextRoot();
      const rows = listAgents(root).map((a) => {
        const v = verdicts(root, a.slug);
        return {
          slug: a.slug,
          title: a.title,
          scope: a.scope,
          approvedForChat: v?.chat ?? false,
          approvedToRun: v?.run ?? false,
          owner: a.owner,
          readOnly: !!v?.readOnlyOwner,
          implicit: a.implicit,
          reportsTo: a.reportsTo,
          team: a.team,
          automations: agentUsage(root, a.slug).automations,
        };
      });
      if (opts.json) {
        console.log(JSON.stringify({ agents: rows }, null, 2));
        return;
      }
      if (rows.length === 0) {
        console.log(chalk.dim('No agents yet.'));
        return;
      }
      console.log(header('Agents'));
      const line = (r: (typeof rows)[number]) => {
        const state = r.readOnly
          ? chalk.dim(`${ownerLabel(r.owner ?? '')}'s · read-only`)
          : r.approvedToRun ? chalk.green('may run') : r.approvedForChat ? chalk.yellow('chat only') : chalk.red('needs approval');
        const used = r.automations.length > 0 ? chalk.dim(` · runs ${r.automations.join(', ')}`) : '';
        const scope = r.scope === 'global' ? chalk.cyan(' · global') : '';
        return `${chalk.bold(r.slug)}  ${r.title}  ${state}${scope}${used}`;
      };
      if (!opts.tree) {
        for (const r of rows) console.log(`  ${line(r)}`);
        return;
      }
      const bySlug = new Map(rows.map((r) => [r.slug, r]));
      const tree = buildTree(rows);
      console.log(chalk.dim('  You'));
      let rootLast = false;
      for (const l of flattenTree(tree, new Set())) {
        const n = tree.nodes.get(l.slug)!;
        if (l.depth === 0) rootLast = l.last;
        const rootRail = l.depth === 0 ? '' : rootLast ? '   ' : '│  ';
        const indent = rootRail + l.guides.map((g) => (g ? '│  ' : '   ')).join('');
        const elbow = l.last ? '└─ ' : '├─ ';
        const team = n.ownTeam ? chalk.cyan(` [${n.ownTeam}]`) : '';
        const note = n.missingManager
          ? chalk.dim(` (reports to ${n.missingManager}, not on this machine)`)
          : n.cycle ? chalk.dim(' (reporting loop: shown at the top)') : '';
        console.log(`  ${indent}${elbow}${line(bySlug.get(l.slug)!)}${team}${note}`);
      }
    });

  agents
    .command('show')
    .argument('<slug>', 'Agent slug')
    .description('Show an agent: its prompt, its soul, its pattern, its approval on this machine, and where it is used')
    .option('--json', 'Emit as JSON')
    .action((slug: string, opts: { json?: boolean }) => {
      const root = ensureContextRoot();
      const agent = getAgent(root, slug);
      const v = verdicts(root, slug);
      if (!agent || !v) {
        error(`No agent named "${slug}" in this project.`);
        process.exitCode = 1;
        return;
      }
      const usage = agentUsage(root, slug);
      const pattern = parsePattern(agent.pattern);
      const target = getRunTarget(root, slug, 'agent');
      const envelope = target ? agentBoardView(root, slug, target) : { board: null, limited: false, held: false, question: false };
      if (opts.json) {
        console.log(JSON.stringify({
          agent: {
            slug: agent.slug, title: agent.title, prompt: agent.prompt, soul: agent.soul, pattern, model: agent.model, effort: agent.effort,
            learning: agent.learning, whiteboard: agent.whiteboard, boardOnly: agent.boardOnly === true, shared: agent.shared, implicit: agent.implicit,
            reportsTo: agent.reportsTo, team: agent.team, autonomy: memberLevel(agent.autonomy),
            approvedForChat: v.chat, approvedToRun: v.run, waits: v.waits, usedBy: usage,
            effective: effectiveEnvelopeLine(envelope, levelChatMode(agent.autonomy)).replace(/^effective: /, ''),
            boardLimited: envelope.limited, boardQuestion: envelope.question,
          },
        }, null, 2));
        return;
      }
      console.log(header(`${agent.title} (${agent.slug})`));
      console.log(`  model: ${agent.model ?? 'default'}  effort: ${agent.effort ?? 'default'}  learning: ${agent.learning ? 'on' : 'off'}  autonomy: ${memberLevel(agent.autonomy)}`);
      if (agent.whiteboard) console.log(`  home board: ${agent.whiteboard}${agent.boardOnly ? '  (scope: board)' : ''}`);
      console.log(`  ${effectiveEnvelopeLine(envelope, levelChatMode(agent.autonomy))}`);
      if (envelope.question) {
        console.log(chalk.yellow(`  ${agent.title} was limited to its board before and now works by its autonomy. Keep it on its board? Answer on its AI Team page, or: dreamcontext agents board-scope ${slug} keep|lift`));
      }
      console.log(`  reports to: ${agent.reportsTo ?? 'you'}${agent.team ? `  team: ${agent.team}` : ''}`);
      console.log(`  chat: ${v.chat ? 'approved' : 'not approved'}  run: ${v.run ? 'approved' : 'not approved'}${v.waits && v.run ? ' (on the last approved version)' : ''}`);
      if (v.waits) console.log(chalk.yellow(`  A change waits for your approval on the AI Team page: ${v.waits}`));
      if (usage.automations.length > 0) console.log(`  automations: ${usage.automations.join(', ')}`);
      if (usage.boards.length > 0) console.log(`  boards: ${usage.boards.join(', ')}`);
      if (usage.tasks.length > 0) console.log(`  tasks: ${usage.tasks.join(', ')}`);
      console.log(`  pattern: ${pattern.lessons.length} lessons, playbook ${pattern.playbook.trim() ? 'set' : 'empty'}`);
      console.log('');
      console.log(agent.prompt);
      console.log('');
      console.log(chalk.dim('soul:'));
      console.log(agent.soul ? `  ${agent.soul.replace(/\n/g, '\n  ')}` : chalk.dim('  (none)'));
    });

  agents
    .command('create')
    .argument('<slug>', 'Kebab-case agent slug')
    .description('Create an agent, approved on this machine')
    .requiredOption('--title <title>', 'Agent name')
    .requiredOption('--prompt <text>', 'Who the agent is and what it knows how to do')
    .option('--soul <text>', 'How it works: stance, tempo, tone, what it refuses (approval-hashed)')
    .option('--soul-file <path>', 'Read the soul from a file')
    .option('--soul-template <id>', `Start the soul from a template (${SOUL_TEMPLATE_LIST})`)
    .option('--model <model>', 'Model override')
    .option('--effort <level>', `Effort (${EFFORT_LEVELS.join(', ')})`)
    .option('--whiteboard <board>', 'Home board: where its work shows and its card lives (not a limit: it runs under its autonomy)')
    .option('--board-only', 'Limit it to its home board (scope: board): only the board, the read verbs and its output folder; no Bash, node, MCP or .env')
    .option('--no-learning', 'Do not keep a pattern of lessons')
    .option('--scope <scope>', 'project (this brain, default) or global (this machine: listed in every project, never in a brain)', 'project')
    .action((slug: string, opts: SoulOptions & { title: string; prompt: string; model?: string; effort?: string; whiteboard?: string; boardOnly?: boolean; learning: boolean; scope: string }) => {
      if (opts.scope !== 'project' && opts.scope !== 'global') {
        fail(new Error(`--scope is project or global, not "${opts.scope}".`));
        return;
      }
      // Made on this Mac, so approved as it is written (`localWriteStamps`, owner 2026-11-07), a
      // global member included. The one exception: a risky prompt or soul from a process that never
      // talks to the owner (an agent run, the Super Agent's crew) waits for his one approval card.
      // Who made it is decided as before (`createNeedsOwner`): a plain Claude shell is the owner's.
      // Anyone else's create is traced, with what it widened and what the risk filter flagged.
      const actor = !createNeedsOwner() ? 'owner' as const : memberActorFromEnv().actor === 'agent' ? 'agent' as const : 'session' as const;
      let soulText = '';
      try { soulText = resolveSoulOption(opts) ?? ''; } catch { soulText = ''; }
      const risks = actor === 'owner' ? [] : createRisks(opts.prompt, soulText);
      const widened = actor === 'owner' ? [] : widensAuthority(null, {
        prompt: opts.prompt, soul: soulText, model: opts.model ?? null, whiteboard: opts.whiteboard ?? null,
        learning: opts.learning, scope: opts.scope === 'global' ? 'global' : 'project',
      }, actor);
      const selfRun = actor !== 'owner' && !localWriteStamps(actor, risks);
      const approve = selfRun ? {} : { approve: { now: new Date() } };
      const unapproved = selfRun ? ` Its text has ${risks.join(', ')}, so it waits for the owner's one approval card on the AI Team page.` : '';
      const trace = (projectRoot: string) => {
        if (actor === 'owner') return;
        traceMemberCreate(projectRoot, { member: slug, by: actor, risks, widened, waits: selfRun });
      };
      if (opts.scope === 'global') {
        try {
          const soul = resolveSoulOption(opts);
          createGlobalAgent({
            slug,
            title: opts.title,
            prompt: opts.prompt,
            soul: soul ?? '',
            model: opts.model ?? null,
            effort: readEffort(opts.effort) ?? null,
            whiteboard: opts.whiteboard ?? null,
            learning: opts.learning,
          }, approve);
          if (actor !== 'owner') {
            try { trace(dirname(ensureContextRoot())); } catch { /* no project here: the global card still waits */ }
          }
          success(`Created the global agent "${slug}" (~/.dreamcontext/agents/${slug}.md): every project lists it${selfRun ? '.' + unapproved : ', approved on this machine.'}`);
        } catch (err) {
          fail(err);
        }
        return;
      }
      const root = ensureContextRoot();
      try {
        const soul = resolveSoulOption(opts);
        registerProject(dirname(root));
        createAgent(root, {
          slug,
          title: opts.title,
          prompt: opts.prompt,
          soul: soul ?? '',
          model: opts.model ?? null,
          effort: readEffort(opts.effort) ?? null,
          whiteboard: opts.whiteboard ?? null,
          ...(opts.boardOnly ? { boardOnly: true } : {}),
          learning: opts.learning,
        }, approve);
        trace(dirname(root));
        success(`Created the agent "${slug}" (agents/${slug}.md)${selfRun ? '.' + unapproved : ', approved on this machine.'}`);
      } catch (err) {
        fail(err);
      }
    });

  agents
    .command('edit')
    .argument('<slug>', 'Agent slug')
    .description('Edit an agent\'s identity; what was approved directly here stays approved. From inside a member (its own Super chat, its run, its crew) only that member')
    .option('--title <title>', 'Agent name')
    .option('--prompt <text>', 'Its prompt')
    .option('--quote <words>', 'A piece of the owner\'s message this edit carries out, as typed: the proof, never stored')
    .option('--soul <text>', 'How it works ("" removes it)')
    .option('--soul-file <path>', 'Read the soul from a file')
    .option('--soul-template <id>', `Replace the soul with a template (${SOUL_TEMPLATE_LIST})`)
    .option('--model <model>', 'Model override ("" for the default)')
    .option('--effort <level>', `Effort (${EFFORT_LEVELS.join(', ')}, or none)`)
    .option('--whiteboard <board>', 'Home board: where its work shows ("" for none). Not a limit unless --board-only')
    .option('--board-only', 'Limit it to its home board (scope: board): no Bash, node, MCP or .env')
    .option('--no-board-only', 'Lift the board limit: it runs under its autonomy level like any member')
    .option('--learning', 'Keep a pattern of lessons')
    .option('--no-learning', 'Stop keeping a pattern of lessons')
    .option('--reports-to <agent>', 'The agent it reports to ("none" = straight to you). Unhashed: changes only how the team is drawn')
    .option('--team <name>', 'Its team\'s name, carried by a lead and inherited by its reports ("none" removes it). Unhashed')
    .option('--summary <text>', 'Its one line "what it does", shown under its name in the member panel ("none" removes it). Unhashed: stays approved')
    .option('--photo <file>', 'Its photo: a PNG, JPEG, GIF or WebP file (4 MB at most, no symlink); "none" removes it. Unhashed: stays approved')
    .option('--autonomy <level>', `How much it decides alone (${CHOOSABLE_AGENT_AUTONOMY.join(', ')}); sets the permission mode of its sessions`)
    .action((slug: string, opts: SoulOptions & { photo?: string; title?: string; prompt?: string; quote?: string; model?: string; effort?: string; whiteboard?: string; boardOnly?: boolean; learning?: boolean; reportsTo?: string; team?: string; autonomy?: string; summary?: string }) => {
      const root = ensureContextRoot();
      try {
        const patch: AgentIdentityPatch = {};
        if (opts.title !== undefined) patch.title = opts.title;
        if (opts.prompt !== undefined) patch.prompt = opts.prompt;
        const soul = resolveSoulOption(opts);
        if (soul !== undefined) patch.soul = soul;
        if (opts.model !== undefined) patch.model = opts.model || null;
        const effort = readEffort(opts.effort);
        if (effort !== undefined) patch.effort = effort;
        if (opts.whiteboard !== undefined) patch.whiteboard = opts.whiteboard || null;
        if (opts.boardOnly !== undefined) patch.boardOnly = opts.boardOnly;
        if (opts.learning !== undefined) patch.learning = opts.learning;
        const autonomy = readAutonomyOption(opts.autonomy);
        if (autonomy !== undefined) patch.autonomy = autonomy;
        // The same validation and write path as the dashboard upload; the file is read and checked
        // BEFORE anything is written, so a refused photo leaves the agent untouched.
        const photoFile = opts.photo !== undefined && opts.photo !== 'none' ? readPhotoFile(opts.photo) : null;
        const place: AgentPlacementPatch = {};
        if (opts.reportsTo !== undefined) place.reportsTo = opts.reportsTo === 'none' ? null : opts.reportsTo;
        if (opts.team !== undefined) place.team = opts.team;
        if (Object.keys(patch).length === 0 && Object.keys(place).length === 0 && opts.photo === undefined && opts.summary === undefined) {
          warn('Nothing to change.');
          return;
        }
        const { actor, self } = memberActorFromEnv();
        // A process of one member edits that member only (owner 2026-11-15), refused before the
        // placement or any identity change lands.
        assertOwnMember(self, slug);
        // A home board is a member's whole reach. Widening no longer waits for a card (a change made
        // on this Mac stamps), so a background run taking a member off its board, or moving it to
        // another, is refused outright, as its autonomy is. Adding a board narrows: allowed.
        if (patch.whiteboard !== undefined && actor === 'agent') {
          const board = getAgent(root, slug)?.whiteboard ?? null;
          if (board && patch.whiteboard !== board) {
            throw new AutomationError('A background run cannot take a member off its home board or move it to another board: that widens what it reaches. Ask the owner to do it on the AI Team page.');
          }
        }
        const viaDoor = touchesHash(patch) && actor !== 'owner';
        // The placement first: it is checked against the team (a loop, an unknown manager) and
        // refused before any identity change lands.
        if (Object.keys(place).length > 0) {
          const placed = setAgentPlacement(root, slug, place);
          if (place.team && !listAgents(root).some((a) => a.reportsTo === slug)) {
            warn(`"${slug}" has no reports yet: its team "${placed.team}" shows once someone reports to it.`);
          }
        }
        // The summary is not approval-hashed either: written directly, as the place in the team.
        if (opts.summary !== undefined) setMemberSummary(root, slug, opts.summary === 'none' ? null : String(opts.summary));
        // Photo is not approval-hashed, so it is written directly (no re-approval, no card) and
        // whoever runs this may set it, as with the title and the place in the team.
        if (opts.photo !== undefined) {
          assertCanSetPhoto(root, slug);
          if (photoFile) updateAgent(root, slug, { photo: storeAgentPhoto(root, slug, photoFile) });
          else {
            updateAgent(root, slug, { photo: null });
            removeAgentPhotoFiles(root, slug);
          }
        }
        if (viaDoor) {
          // One door with `team amend` (plan-r10 1e): checks, trace, revert, and the stamp rule.
          const { prompt, soul: newSoul, ...extra } = patch;
          // The member's own Super chat correcting its own text: the owner talks to it there, so it
          // writes as a Super does (`team amend`): approved, flagged text named on the trace row.
          const ownSuper = memberSuperProcess() === slug && Object.keys(extra).length === 0;
          const a = amendMember(root, {
            member: slug, by: ownSuper ? 'super' : actor as Exclude<typeof actor, 'owner'>, self,
            ...(opts.quote ? { quote: opts.quote, ownerQuote: quoteHere(opts.quote) } : {}),
            why: `edited with \`dreamcontext agents edit\` from ${ownSuper ? 'its own Super chat' : actor === 'session' ? 'a chat session' : 'a background run'}`,
            ...(prompt !== undefined ? { prompt } : {}),
            ...(newSoul !== undefined ? { soul: newSoul } : {}),
            extra,
          });
          console.log(`AMENDED ${a.id}${a.waits ? ' waits' : ''}`);
          console.log(amendedReceipt(root, slug, a));
          success(`Saved "${slug}". ${SESSION_EDIT_REFUSAL}${a.waits ? ' This one waits for that card.' : ''}`);
          return;
        }
        // His own edit: stamped as before, and traced (`agents amendments`), so he can take it back.
        if (Object.keys(patch).length > 0) ownerEdit(root, slug, patch, { why: 'edited with `dreamcontext agents edit`' });
        success(`Saved "${slug}".`);
      } catch (err) {
        fail(err instanceof AmendmentRefused ? new AutomationError(`${err.code}: ${err.message}`) : err);
      }
    });

  agents
    .command('board-scope')
    .argument('<slug>', 'Agent slug')
    .argument('<answer>', 'keep (limit it to its board: writes scope: board) or lift (keep running under its autonomy level)')
    .description('Answer the one offer an older home-board agent carries: keep it limited to its board? It runs by its autonomy until then (refused inside a Claude session or an agent run)')
    .action((slug: string, answer: string) => {
      if (refuseSelfApproval(process.env)) return;
      if (answer !== 'keep' && answer !== 'lift') {
        fail(new AutomationError(`Answer keep or lift, not "${answer}".`));
        return;
      }
      const root = ensureContextRoot();
      try {
        const r = answerBoardScope(root, slug, answer === 'keep');
        settleApprovalQuestions(root, slug);
        success(r.kept
          ? `${r.title} stays limited to its board (scope: board is in its file now; untick it in its Edit dialog to lift it later).`
          : `${r.title} now runs under its autonomy level; its board still shows its work.`);
      } catch (err) {
        fail(err);
      }
    });

  agents
    .command('amendments')
    .argument('<slug>', 'Agent slug')
    .description('What the Super Agent changed in this member: when, why, and what it replaced')
    .option('--json', 'JSON output (the full text before and after)')
    .action((slug: string, opts: { json?: boolean }) => {
      const root = ensureContextRoot();
      const list = listAmendments(dirname(root), slug);
      if (opts.json) { console.log(JSON.stringify({ amendments: list }, null, 2)); return; }
      if (list.length === 0) { console.log(chalk.dim('No amendments.')); return; }
      for (const a of list) {
        const what = a.changes.map((c) => (c.routine ? `${c.routine} ${c.field}` : c.field)).join(', ');
        console.log(`${a.id}  ${a.at.slice(0, 16).replace('T', ' ')}  ${what}${a.revertedAt ? chalk.dim('  (taken back)') : ''}`);
        console.log(`  ${a.why}`);
      }
    });

  agents
    .command('revert')
    .argument('<slug>', 'Agent slug')
    .argument('<id>', 'Amendment id (`agents amendments <slug>`)')
    .description('Take a Super Agent amendment back (inside a session: only the member itself, on his words with --quote)')
    .option('--quote <words>', 'His words in this conversation asking to take it back (a member\'s own session)')
    .action((slug: string, id: string, opts: { quote?: string }) => {
      const root = ensureContextRoot();
      const { actor, self } = memberActorFromEnv();
      if (inSession(process.env)) {
        // D8: the member itself takes its own change back on his words, typed here, about those lines.
        const entry = listAmendments(dirname(root), slug).find((a) => a.id === id);
        const ok = !!opts.quote && self === slug && actor !== 'agent' && !!entry
          && quoteTypedHere(opts.quote) && entry.changes.every((c) => quoteCoversChange(opts.quote!, c.after, c.before));
        if (!ok) { if (refuseSelfApproval(process.env)) return; }
      }
      try {
        const done = revertAmendment(root, slug, id, { by: inSession(process.env) ? actor : 'owner' });
        settleApprovalQuestions(root, slug);
        console.log(`AMENDED ${done.id} reverted`);
        success(`Took ${id} back: "${slug}" reads as it did before.`);
      } catch (err) {
        fail(err);
      }
    });

  agents
    .command('approve')
    .argument('<slug>', 'Agent slug')
    .description('Review and approve an agent to run on this machine (refused inside a Claude session or an agent run)')
    .option('-y, --yes', 'Skip the interactive confirmation')
    .action(async (slug: string, opts: { yes?: boolean }) => {
      if (refuseSelfApproval(process.env)) return;
      const root = ensureContextRoot();
      const target = getRunTarget(root, slug, 'agent');
      if (!target) {
        error(`No agent named "${slug}" in this project.`);
        process.exitCode = 1;
        return;
      }
      try {
        const projectRoot = dirname(root);
        if (checkApproval(projectRoot, target, undefined, 'run').approved) {
          success(`"${slug}" is already approved to run here.`);
          return;
        }
        console.log(header(`Approve: ${slug}`));
        // Every hashed field, call settings included: this is exactly what a grant covers.
        const fields = approvalFields(target);
        for (const key of APPROVAL_DIFF_FIELDS) {
          const value = fields[key];
          const shown = value === null || value === ''
            ? chalk.dim('(none)')
            : typeof value === 'object' ? JSON.stringify(value, null, 2).replace(/\n/g, '\n    ') : String(value);
          console.log(chalk.dim(`  ${key}:`));
          console.log(`    ${shown}`);
        }
        if (!opts.yes) {
          const ok = await confirm({ message: `Approve "${slug}" to run on this machine?`, default: false });
          if (!ok) {
            warn('Not approved.');
            return;
          }
        }
        registerProject(projectRoot);
        approveAutomation(projectRoot, target, new Date());
        settleApprovalQuestions(root, slug);
        success(`Approved "${slug}" to run on this machine.`);
      } catch (err) {
        fail(err);
      }
    });

  agents
    .command('share')
    .argument('<slug>', 'Agent slug')
    .description('Publish this agent to the synced brain — private by default')
    .action((slug: string) => {
      const root = ensureContextRoot();
      const agent = getAgent(root, slug);
      if (!agent) {
        error(`No agent named "${slug}" in this project.`);
        process.exitCode = 1;
        return;
      }
      try {
        if (agent.implicit) {
          // Not split yet: the agent IS its automation file.
          setAutomationShared(root, slug, true);
          shareAutomation(root, slug);
        } else {
          setAgentShared(root, slug, true);
          shareAgent(root, slug);
        }
        success(`"${slug}" is shared.`);
      } catch (err) {
        fail(err);
      }
    });

  agents
    .command('unshare')
    .argument('<slug>', 'Agent slug')
    .description('Stop publishing this agent from this machine (refused while a shared automation uses it)')
    .action((slug: string) => {
      const root = ensureContextRoot();
      const agent = getAgent(root, slug);
      if (!agent) {
        error(`No agent named "${slug}" in this project.`);
        process.exitCode = 1;
        return;
      }
      const sharedUsers = agentUsage(root, slug).automations
        .filter((a) => a !== slug || !agent.implicit)
        .filter((a) => getRunTarget(root, a, 'automation')?.shared === true);
      if (sharedUsers.length > 0) {
        error(`A shared automation runs as "${slug}" (${sharedUsers.join(', ')}): unshare it first, or teammates would run it with no agent.`);
        process.exitCode = 1;
        return;
      }
      try {
        if (agent.implicit) {
          setAutomationShared(root, slug, false);
          unshareAutomation(root, slug);
        } else {
          setAgentShared(root, slug, false);
          unshareAgent(root, slug);
        }
        success(`"${slug}" is no longer shared from this machine (copies already pushed stay in git history).`);
      } catch (err) {
        fail(err);
      }
    });

  agents
    .command('remove')
    .argument('<slug>', 'Agent slug')
    .description('Delete an agent (refused while an automation runs as it)')
    .option('-y, --yes', 'Skip the interactive confirmation')
    .action(async (slug: string, opts: { yes?: boolean }) => {
      // A delete takes its amendment history with it, and a new member of that name is a new start.
      if (inSession()) {
        error('Deleting a member is the owner\'s step, and this is a Claude session or an agent run. He deletes it on the AI Team page.');
        process.exitCode = 1;
        return;
      }
      const root = ensureContextRoot();
      if (!getAgent(root, slug)) {
        error(`No agent named "${slug}" in this project.`);
        process.exitCode = 1;
        return;
      }
      if (!opts.yes) {
        const ok = await confirm({ message: `Delete the agent "${slug}"?`, default: false });
        if (!ok) return;
      }
      try {
        const result = removeAgent(root, slug);
        if (!result.removed) {
          error(`"${slug}" still runs ${result.usedBy.join(', ')}. Remove those automations first.`);
          process.exitCode = 1;
          return;
        }
        success(`Deleted the agent "${slug}".`);
      } catch (err) {
        fail(err);
      }
    });

  agents
    .command('sync')
    .description('Agents ride the brain sync: show the switch and this machine\'s state, or confirm it here')
    .option('--confirm', 'Turn agent sync on (if off) and confirm it on THIS machine: its agents start to sync')
    .option('--json', 'Emit as JSON')
    .action((opts: { confirm?: boolean; json?: boolean }) => {
      const root = ensureContextRoot();
      if (opts.confirm) {
        // The owner's call, never an agent's: confirming publishes this machine's agents.
        if (insideAgentRun()) {
          error('An agent run cannot turn on agent sync. Ask the owner to confirm it on the AI Team page.');
          process.exitCode = 1;
          return;
        }
        const r = confirmAgentSyncHere(root);
        success(`Agent sync is on for this machine${r.renamed > 0 ? ` (${r.renamed} thread day file${r.renamed === 1 ? '' : 's'} renamed for this machine)` : ''}. The next brain sync pushes your agents; run \`dreamcontext brain sync\` to send them now.`);
        return;
      }
      const state = agentSyncState(root);
      const preview = state.active ? { files: [] as string[], hits: [] as { file: string; line: number; rule: string; severity: string }[] } : agentSyncPreview(root);
      if (opts.json) {
        console.log(JSON.stringify({ ...state, filesToSync: preview.files.length, hits: preview.hits }, null, 2));
        return;
      }
      console.log(header('Agent sync'));
      console.log(`  Brain switch: ${state.switchOn ? chalk.green('on') : chalk.dim('off')}`);
      console.log(`  This machine: ${state.confirmedHere ? chalk.green('confirmed') : chalk.yellow('not confirmed')}`);
      if (!state.active) {
        console.log(chalk.dim(`  ${preview.files.length} file(s) would start to sync from here. Every machine on this brain must run this version first: an older version overwrites its own same-named agents when it pulls.`));
        for (const h of preview.hits) console.log(`  ${h.severity === 'block' ? chalk.red('held') : chalk.yellow('check')}  ${h.file}:${h.line}  ${h.rule}`);
      }
    });

  agents
    .command('bring-here')
    .argument('<slug>', 'Agent slug')
    .description('Run this agent on THIS machine from now on (same login, several machines); the other machine stops at its next pull')
    .action((slug: string) => {
      const root = ensureContextRoot();
      if (insideAgentRun()) {
        error('An agent run cannot move an agent between machines. Ask the owner.');
        process.exitCode = 1;
        return;
      }
      const agent = getAgent(root, slug);
      if (!agent) {
        error(`No agent named "${slug}" in this project.`);
        process.exitCode = 1;
        return;
      }
      try {
        assertOwned({ owner: agent.owner }, agent.title || slug);
        writeActiveHere(root, slug, agent.owner);
        success(`${agent.title || slug} runs on this machine now. Run \`dreamcontext brain sync\` so your other machine learns it at its next pull.`);
      } catch (err) {
        fail(err);
      }
    });

  agents
    .command('inbox')
    .description('What waits for you here: held secrets, tasks assigned outside the app, renamed agents, patterns to adopt')
    .option('--json', 'Emit as JSON')
    .action((opts: { json?: boolean }) => {
      const root = ensureContextRoot();
      scanOutsideAssignments(root);
      const rows = listInboxRows(dirname(root));
      if (opts.json) {
        console.log(JSON.stringify({ rows }, null, 2));
        return;
      }
      if (rows.length === 0) {
        console.log(chalk.dim('Nothing waits for you.'));
        return;
      }
      console.log(header('Waiting for you'));
      for (const r of rows) console.log(`  ${chalk.bold(r.kind)}  ${r.title}${r.detail ? chalk.dim(` (${r.detail})`) : ''}`);
      console.log(chalk.dim('  Answer them on the AI Team page.'));
    });

  agents
    .command('history <slug> [trace]')
    .description('An agent\'s past runs and conversations, newest first (what the agent itself reads to remember); `history show <w_id>` prints one past-work trace whole')
    .option('--search <words>', 'Only lines containing these words (case-insensitive), newest first, at most 50; then its past-work traces that match')
    .option('--all', 'With --search: a global member\'s past work in every project (refused in an app\'s session)')
    .option('--before <cursor>', 'Continue below this cursor (printed at the end of a page)')
    .option('--limit <n>', 'Sessions per page (default 8), or hits for --search (max 50)')
    .option('--json', 'Emit as JSON')
    .action(async (slug: string, trace: string | undefined, opts: { search?: string; before?: string; limit?: string; json?: boolean; all?: boolean }) => {
      const root = ensureContextRoot();
      if (slug === 'show' && trace) {
        const members = [...new Set([...listAgents(root).map((a) => a.slug), ...(process.env.DREAMCONTEXT_AGENT_CHAT ? [process.env.DREAMCONTEXT_AGENT_CHAT] : [])])];
        const t = findTrace(root, trace, members, undefined, appViewer(root));
        if (!t) { error(`No past-work trace "${trace}" here.`); process.exitCode = 1; return; }
        if (opts.json) { console.log(JSON.stringify(t, null, 2)); return; }
        console.log(header(`${t.kind === 'run' ? 'Run' : 'Job'} · ${t.at.slice(0, 16).replace('T', ' ')} · ${t.project.name} · ${t.status}`));
        for (const a of t.asks) console.log(`  ${chalk.bold(a.by)}: ${a.text}`);
        if (t.did) console.log(`  ${chalk.bold('you')}: ${t.did}`);
        if (t.files.length) console.log(`  ${chalk.bold('files')}: ${t.files.join(', ')}`);
        if (t.document) console.log(`  ${chalk.bold('document')}: ${t.document}`);
        return;
      }
      if (opts.all && appSession(root)) {
        error('`history --all` is not open to an app: an app sees only its own work.');
        process.exitCode = 1;
        return;
      }
      if (!getAgent(root, slug)) {
        error(`No agent named "${slug}" in this project.`);
        process.exitCode = 1;
        return;
      }
      const n = opts.limit !== undefined ? Number.parseInt(opts.limit, 10) : undefined;
      const limit = n !== undefined && Number.isFinite(n) && n > 0 ? n : undefined;
      // The agent's own view: its private sources and this machine's entries, plus its talks here.
      // Read-only: the CLI never writes or prunes the session index (it cannot see live chats).
      if (opts.search !== undefined) {
        const found = searchAgentHistory(root, slug, opts.search, { audience: 'agent', before: opts.before ?? null, limit });
        // Its past-work traces after the run/talk hits (D12): through the app's index, else the files.
        const traces = await searchPastWork(root, slug, opts.search, { all: opts.all === true, viewer: appViewer(root) });
        if (opts.json) { console.log(JSON.stringify({ ...found, traces }, null, 2)); return; }
        if (found.hits.length === 0 && traces.length === 0) { console.log(chalk.dim('Nothing found.')); return; }
        for (const h of found.hits) {
          const who = h.who === 'owner' ? 'the owner' : h.who === 'app' ? 'an app, not the owner' : 'you';
          const where = h.kind === 'talk' ? 'a conversation' : h.title;
          console.log(`${chalk.dim(h.at)}  ${chalk.bold(who)} ${chalk.dim(`(${where})`)}: ${oneLine(h.text, 400)}`);
        }
        if (found.nextBefore) console.log(chalk.dim(`  more: --before '${found.nextBefore}'`));
        if (traces.length) {
          console.log(header('Past work'));
          for (const t of traces) console.log(`  ${t.line}`);
          console.log(chalk.dim('  One whole: dreamcontext agents history show <w_id>'));
        }
        return;
      }
      const page = listAgentHistory(root, slug, { audience: 'agent', before: opts.before ?? null, maxSessions: limit });
      if (opts.json) { console.log(JSON.stringify(page, null, 2)); return; }
      if (page.sessions.length === 0) { console.log(chalk.dim('No history.')); return; }
      for (const s of page.sessions) {
        const head = s.kind === 'talk' ? `Conversation with the owner · ${s.startedAt}` : `${s.title} ran · ${s.startedAt}${s.status ? ` · ${s.status}` : ''}`;
        console.log(header(head));
        if (s.missing) console.log(chalk.dim('  (no longer on this machine)'));
        for (const r of s.rows) console.log(`  ${chalk.bold(r.kind === 'user' ? (r.via === 'app' ? 'an app, not the owner' : 'owner') : 'you')}: ${oneLine(r.text, 400)}`);
      }
      if (page.nextBefore) console.log(chalk.dim(`  older: --before '${page.nextBefore}'`));
    });

  // The member scorecard (plan uye-karnesi C4).
  registerScorecardCommands(agents);
}

/** An app's chat or an app's run: never handed another project's work (G2). */
function appSession(root: string): boolean {
  return appViewer(root) !== null;
}

/** An app's session as a past-work viewer (its own runs only), or null for the owner's. */
function appViewer(root: string): { app: string | null } | null {
  return pastWorkViewer(root);
}

/** A message flattened to one line of at most `max` characters. */
function oneLine(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}
