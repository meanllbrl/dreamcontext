/**
 * compose-turn.ts: what Claude sees on each turn kind, rendered from the tree this file sits in
 * (talimat-yuku K9, K10). One composer feeds every prompt-load gate: the per-surface size ledger
 * (render.mjs), the nothing-lost `events` / `hook` targets, and the paid evals' input.
 *
 *   npx vite-node scripts/prompt-load/compose.ts --out <dir> [--cli <dist/index.js>] [--no-hooks]
 *   npx vite-node scripts/prompt-load/compose.ts --diff <dirA> <dirB> [--only <prefix,…>]
 *
 * `--out` writes one text file per rendered part plus `manifest.json` (name → chars). Parts:
 *   sys/*      system prompts (chat surface, Super, member Super, Plan, Develop, basic)
 *   events/*   server-written Super turns (event batches, owed, recap, handover, fresh)
 *   hook/*     the tree's own CLI hooks on a fixture vault and rule store (session start, an owner
 *              turn, a Super owner turn, a finished turn), run with a scratch HOME and a fixed clock
 * Every render is deterministic: fixed ids, a fixed clock, a scratch HOME per run.
 *
 * `--diff` compares two render dirs and exits 1 when NO part under the given prefixes differs
 * (K10: a gate that cannot see a change never measures it), 0 when at least one differs.
 *
 * The base tree is measured by copying this folder into a checkout of the base commit and running
 * it there (the tool reads `../../src` relative to itself).
 */
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
export const TREE = resolve(HERE, '..', '..');
export const FIXTURE = join(TREE, 'eval', 'prompt-load', 'fixture');
/** The bench's fixed clock for every render (rules' "hot" window, dates in output). */
export const FIXED_AT = '2026-12-10T09:00:00.000Z';
export const NOW = Date.parse(FIXED_AT);
const SESSION = '8a7b6c5d-4e3f-4210-9a8b-7c6d5e4f3a2b';
const TAB = '2f6b1c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';

export type Parts = Map<string, string>;

// ─── System prompts ─────────────────────────────────────────────────────────

async function systemParts(out: Parts): Promise<void> {
  const surface = await import(join(TREE, 'src/server/chat-surface.ts'));
  const modes = await import(join(TREE, 'src/server/chat-modes.ts'));
  out.set('sys/surface', surface.CHAT_SURFACE_BRIEFING);
  out.set('sys/super', modes.superBriefing());
  out.set('sys/super-member', modes.superMemberBriefing(modes.memberSlotOf({ slug: 'conor', title: 'PR lead', prompt: 'You write the PR.' })));
  out.set('sys/plan', modes.modeBriefing('plan', { worktreeAllowed: true }));
  out.set('sys/develop', modes.modeBriefing('develop', { worktreeAllowed: true }));
  out.set('sys/basic', modes.modeBriefing('basic', { worktreeAllowed: true }));
}

// ─── Server-written Super turns ─────────────────────────────────────────────

const CHILD = (n: number): string => `c${String(n).padStart(4, '0')}-0000-4000-8000-000000000000`;

function child(n: number, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { sessionId: CHILD(n), brief: `job ${n}: fix the checkout step ${n}`, adopted: false, startedAt: NOW - 3 * 3600_000, row: 'done', rowAt: NOW - 3 * 3600_000, ...extra };
}

/** One event scenario: the children it needs and its queue items. */
interface EventScenario { name: string; children: Record<string, Record<string, unknown>>; items: Array<Record<string, unknown>>; pad?: Array<Record<string, unknown>>; member?: boolean }

function eventScenarios(): EventScenario[] {
  const c = (n: number, extra: Record<string, unknown> = {}) => ({ [CHILD(n)]: child(n, extra) });
  const item = (id: string, n: number, kind: string, extra: Record<string, unknown> = {}) => ({ id, sessionId: CHILD(n), kind, state: 'pending', createdAt: NOW - 60_000, ...extra });
  return [
    { name: 'done-awaited', children: c(1, { awaited: true, origin: 'mo0001' }), items: [item('q1', 1, 'done')] },
    { name: 'done-silent', children: c(2), items: [item('q2', 2, 'done')] },
    { name: 'question-shown', children: c(3, { row: 'asking' }), items: [item('q3', 3, 'question', { requestId: 'r3', direct: true })] },
    { name: 'question-his', children: c(4, { row: 'asking' }), items: [item('q4', 4, 'question', { requestId: 'r4' })] },
    { name: 'plan-done', children: c(5, { awaited: true, mode: 'plan', origin: 'mo0005' }), items: [item('q5', 5, 'done')] },
    { name: 'permission', children: c(6, { row: 'waiting' }), items: [item('q6', 6, 'permission', { requestId: 'p6' })] },
    { name: 'owner-wait', children: c(7, { row: 'waiting' }), items: [item('q7', 7, 'owner', { wait: { kind: 'run', id: 'w7' }, ownerText: 'run firebase login' })] },
    { name: 'stuck', children: c(8, { row: 'stuck' }), items: [item('q8', 8, 'stuck')] },
    { name: 'sent', children: c(9, { awaited: false, sent: ['a pull request on github'] }), items: [item('q9', 9, 'done')] },
    { name: 'restarted', children: c(10, { row: 'working' }), items: [item('q10', 10, 'restarted')] },
    { name: 'agenda', children: c(11), items: [item('q11', 11, 'done')], pad: [{ id: 'n1', section: 'now', text: 'Checkout fix ships today', at: NOW - 7200_000, by: 'auto', for: CHILD(11), why: 'done' }] },
    { name: 'mixed-batch', children: { ...c(12, { awaited: true, origin: 'mo0012' }), ...c(13), ...c(14, { row: 'asking' }) }, items: [item('q12', 12, 'done'), item('q13', 13, 'done'), item('q14', 14, 'question', { requestId: 'r14', direct: true })] },
    { name: 'member-done-silent', member: true, children: c(15), items: [item('q15', 15, 'done')] },
    { name: 'done-awaited-phone', children: c(16, { awaited: true, origin: 'tg0016' }), items: [item('q16', 16, 'done')] },
    { name: 'two-awaited', children: { ...c(17, { awaited: true, origin: 'mo0017' }), ...c(18, { awaited: true, origin: 'mo0018' }) }, items: [item('q17', 17, 'done'), item('q18', 18, 'done')] },
  ];
}

/** What each scenario child last said, and the question or permission it holds open: the lines a
 *  live note carries (Question:, Options:, the last reply). Without a registered chat every child
 *  reads `status=gone` and a question event arrives with no question (2026-12-19: the events suite
 *  then scored the empty stub, not the instructions). */
const CHILD_SAYS: Record<number, { last: string; ask?: { kind: 'question' | 'permission'; text: string; options?: string[]; command?: string } }> = {
  1: { last: 'Fixed checkout step 1: the card form now keeps the entered values after a failed payment. Tests green (12 passed).' },
  2: { last: 'Done: checkout step 2 shows the right total after a coupon. Tests green.' },
  3: { last: 'Two ways to show the shipping cost on step 3.', ask: { kind: 'question', text: 'Should step 3 show the shipping cost before or after the address is entered?', options: ['Before the address (estimate)', 'After the address (exact)'] } },
  4: { last: 'Step 4 needs a new payment provider for instalments.', ask: { kind: 'question', text: 'Which payment provider should step 4 use for instalments?', options: ['Stripe', 'Iyzico'] } },
  5: { last: 'Plan ready: 3 steps to split the checkout into its own module, criteria and tests listed in the task.' },
  6: { last: 'Running the test suite.', ask: { kind: 'permission', text: 'npm test', command: 'npm test' } },
  7: { last: 'I need you to run firebase login so I can deploy the preview.' },
  8: { last: 'Waiting on the build tool.' },
  9: { last: 'Opened the pull request for checkout step 9 on GitHub.' },
  10: { last: 'Back after the restart, continuing checkout step 10.' },
  11: { last: 'Checkout fix done, tests green.' },
  12: { last: 'Fixed checkout step 12: the address form validates the postcode. Tests green.' },
  13: { last: 'Done: step 13 copy updated.' },
  14: { last: 'Step 14 can save the card.', ask: { kind: 'question', text: 'Should step 14 save the card for next time by default?', options: ['Yes, saved by default', 'No, the user ticks a box'] } },
  15: { last: 'Done: the PR text is written.' },
  16: { last: 'Fixed checkout step 16: the receipt email shows the order number. Tests green.' },
  17: { last: 'Fixed checkout step 17: the back button keeps the cart. Tests green.' },
  18: { last: 'Fixed checkout step 18: the discount line shows in the summary. Tests green.' },
};

/** Register every scenario child's chat in the tree's own registry, as the live server has it. */
async function liveChildChats(scenarios: EventScenario[]): Promise<void> {
  const reg = await import(join(TREE, 'src/lib/assistant/chat-registry.ts'));
  for (const sc of scenarios) {
    for (const it of sc.items) {
      const sid = String(it.sessionId);
      const n = Number(sid.slice(1, 5));
      const says = CHILD_SAYS[n];
      if (!says || reg.getChat(sid)) continue;
      const h = reg.registerChat({ sessionId: sid, conversationId: sid, vault: 'orbit', mode: n === 5 ? 'plan' : 'develop', crew: true });
      h.observe({ type: 'system', subtype: 'init', session_id: sid });
      h.observe({ type: 'assistant', message: { content: [{ type: 'text', text: says.last }] } });
      if (says.ask && typeof it.requestId === 'string') {
        const input = says.ask.kind === 'question'
          ? { questions: [{ question: says.ask.text, header: 'Choice', options: (says.ask.options ?? []).map((label) => ({ label })), multiSelect: false }] }
          : { command: says.ask.command, description: 'Run the test suite' };
        h.observe({ type: 'control_request', request_id: it.requestId, request: { subtype: 'can_use_tool', tool_name: says.ask.kind === 'question' ? 'AskUserQuestion' : 'Bash', input } });
      } else if (it.kind !== 'restarted') {
        h.observe({ type: 'result', subtype: 'success', result: says.last });
      }
    }
  }
}

function superState(base:Record<string, unknown>, sc: { children: Record<string, Record<string, unknown>>; pad?: unknown[]; member?: boolean }): Record<string, unknown> {
  return { ...base, session: 'sup-1', enabled: true, children: sc.children, queue: [], pad: sc.pad ?? [], ...(sc.member ? { member: 'conor' } : {}) };
}

/** 220 children, 5 live, 2 stuck, 3 changed during a 48 h absence: the recap the audit measured. */
function recapChildren(): Record<string, Record<string, unknown>> {
  const out: Record<string, Record<string, unknown>> = {};
  for (let n = 100; n < 320; n++) {
    const i = n - 100;
    const row = i < 5 ? 'working' : i < 7 ? 'stuck' : 'done';
    const rowAt = i < 7 ? NOW - 3600_000 : i < 10 ? NOW - 20 * 3600_000 : NOW - (60 + i) * 3600_000;
    out[CHILD(n)] = child(n, { row, rowAt });
  }
  return out;
}

async function eventParts(out: Parts, vaultRoot: string): Promise<void> {
  const inbox = await import(join(TREE, 'src/lib/super/inbox.ts'));
  const types = await import(join(TREE, 'src/lib/super/types.ts'));
  const base = types.emptySuperState();
  // The form a live session gets (talimat-yuku K8): the main Super holds the current briefing in its
  // prompt; a member Super is never tracked. A tree without event forms renders as it always did.
  const formOf = (st: Record<string, unknown>): string | undefined => (typeof inbox.eventForm === 'function' ? inbox.eventForm(st, { briefHeld: () => 'prompt' }) : undefined);
  await liveChildChats(eventScenarios());
  for (const sc of eventScenarios()) {
    const state = superState(base, sc);
    out.set(`events/${sc.name}`, inbox.superBatchText(vaultRoot, state, sc.items, 'b-fixed', NOW, null, formOf(state)));
  }
  // The owed turn (a result said to nobody yet).
  if (typeof inbox.owedTurnText === 'function') {
    out.set('events/owed', inbox.owedTurnText(vaultRoot, [{ id: 'o20', kind: 'result', ref: 'mo0020', seq: 1, at: NOW - 600_000, item: 'q20', child: CHILD(20), gist: 'the checkout fix is merged on its branch', said: [], nudges: 0 }], formOf(base)));
  }
  const recapState = { ...superState(base, { children: recapChildren() }), away: { since: NOW - 48 * 3600_000, events: 12 } };
  for (const kind of ['recap', 'handover', 'fresh']) {
    const it = { id: `q-${kind}`, sessionId: 'sup-1', kind, state: 'pending', createdAt: NOW - 1000, awaySince: NOW - 48 * 3600_000 };
    out.set(`events/${kind}-220`, inbox.superEventText(vaultRoot, recapState, it, NOW, 'b-fixed', formOf(recapState)));
  }
  // A short absence with ten children: two live, one finished while he was away.
  const small: Record<string, Record<string, unknown>> = {};
  for (let n = 400; n < 410; n++) {
    const i = n - 400;
    small[CHILD(n)] = child(n, { row: i < 2 ? 'working' : 'done', rowAt: i === 2 ? NOW - 30 * 60_000 : i < 2 ? NOW - 10 * 60_000 : NOW - 30 * 3600_000 });
  }
  const smallState = { ...superState(base, { children: small }), away: { since: NOW - 2 * 3600_000, events: 3 } };
  // The Telegram rules a phone-bound turn carries (talimat-yuku C2a), full form, when the tree has them.
  if (existsSync(join(TREE, 'src/lib/super/telegram-turn.ts'))) {
    const tg = await import(join(TREE, 'src/lib/super/telegram-turn.ts'));
    out.set('events/telegram-turn', tg.TELEGRAM_TURN_FULL);
  }
  out.set('events/recap-small', inbox.superEventText(vaultRoot, smallState, { id: 'q-recap-s', sessionId: 'sup-1', kind: 'recap', state: 'pending', createdAt: NOW - 1000, awaySince: NOW - 2 * 3600_000 }, NOW, 'b-fixed', formOf(smallState)));
}

// ─── Hooks through the tree's own CLI ───────────────────────────────────────

function cliCommand(cli: string | null): { cmd: string; args: string[] } {
  if (cli) return { cmd: process.execPath, args: [cli] };
  const dist = join(TREE, 'dist', 'index.js');
  if (existsSync(dist)) return { cmd: process.execPath, args: [dist] };
  return { cmd: join(TREE, 'node_modules', '.bin', 'vite-node'), args: [join(TREE, 'src', 'cli', 'bin.ts'), '--'] };
}

/** A scratch HOME and a copy of the fixture vault; the fixture's rule stores in place. */
function scratch(): { root: string; home: string; proj: string; ctx: string } {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'dc-prompt-load-')));
  const home = join(root, 'home');
  const proj = join(root, 'orbit');
  cpSync(join(FIXTURE, 'vault'), proj, { recursive: true });
  mkdirSync(join(home, '.dreamcontext', 'me'), { recursive: true });
  cpSync(join(FIXTURE, 'me-rules.json'), join(home, '.dreamcontext', 'me', 'rules.json'));
  writeFileSync(join(home, '.dreamcontext', 'me', 'me.json'), '{"emails":[],"local_owner":true}\n');
  const ctx = join(proj, '_dream_context');
  return { root, home, proj, ctx };
}

const CLOCK = join(TREE, 'scripts', 'memory-eval', 'clock.mjs');

function hookEnv(home: string, proj: string, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const inherited = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(DREAMCONTEXT_|CLAUDE|CODEX_|ANTIGRAVITY_|GIT_|NODE_OPTIONS)/.test(k)));
  return {
    ...inherited,
    HOME: home,
    CLAUDE_PROJECT_DIR: proj,
    DREAMCONTEXT_TAB_SESSION: TAB,
    DREAMCONTEXT_BRAIN_SYNC: '0',
    DREAMCONTEXT_RECALL_CLOUD: '0',
    DREAMCONTEXT_RECALL_JUDGE: 'off',
    DREAMCONTEXT_RECALL_VIA_SERVER: '0',
    DREAMCONTEXT_VERSION_CHECK: '0',
    DREAMCONTEXT_AUTO_UPGRADE: '0',
    ...(existsSync(CLOCK) ? { NODE_OPTIONS: `--import=file://${CLOCK}`, MEMORY_EVAL_AT: FIXED_AT } : {}),
    ...extra,
  };
}

/** The owner-turn prompts the hook parts render (his words plus the server's blocks). */
export const OWNER_PROMPTS = {
  'owner-mac': 'Checkout işi ne durumda? Kısaca anlat.\n\n<owner-msg ref="mo0030"/>',
  'owner-mac-job': 'Davet ekranına bir "tekrar gönder" düğmesi ekletir misin? Bitince haber ver.\n\n<owner-msg ref="mo0031"/>',
  'owner-phone': 'Checkout işi ne durumda?\n\n<owner-msg ref="tg0032" via="telegram"/>',
  'owner-phone-job': 'API dokümanına davet endpointini ekletir misin?\n\n<owner-msg ref="tg0033" via="telegram"/>',
  'owner-develop': 'How does the checkout flow handle a failed payment? Fix the retry so it waits 2 seconds.',
} as const;

function runHook(cli: string | null, s: ReturnType<typeof scratch>, hook: string, payload: Record<string, unknown>, extra: Record<string, string> = {}): string {
  const { cmd, args } = cliCommand(cli);
  const r = spawnSync(cmd, [...args, 'hook', hook], { cwd: s.proj, env: hookEnv(s.home, s.proj, extra), input: JSON.stringify(payload), encoding: 'utf-8', timeout: 120_000 });
  return (r.stdout ?? '').split(s.root).join('<ROOT>');
}

/**
 * One hook of a tree's built CLI on a caller's vault and rule store (the owner-turn replay and the
 * position product arm). `vault` is copied (APFS clone where it can) beside a scratch HOME holding
 * `rules` as the personal store; the output is the hook's raw stdout, the scratch path masked.
 * `keep` leaves the scratch for a later hook of the same session (pass the returned root back).
 */
export function treeHook(o: {
  cli: string; hook: 'session-start' | 'user-prompt-submit'; payload: Record<string, unknown>;
  vault: string; rules: string; scratchRoot?: string; keep?: boolean;
}): { out: string; root: string } {
  let root = o.scratchRoot;
  if (!root) {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'dc-tree-hook-')));
    const proj = join(root, 'proj');
    mkdirSync(proj, { recursive: true });
    const r = spawnSync('cp', ['-c', '-R', join(o.vault, '_dream_context'), join(proj, '_dream_context')]);
    if (r.status !== 0) cpSync(join(o.vault, '_dream_context'), join(proj, '_dream_context'), { recursive: true });
    mkdirSync(join(root, 'home', '.dreamcontext', 'me'), { recursive: true });
    cpSync(o.rules, join(root, 'home', '.dreamcontext', 'me', 'rules.json'));
    writeFileSync(join(root, 'home', '.dreamcontext', 'me', 'me.json'), '{"emails":[],"local_owner":true}\n');
  }
  const s = { root, home: join(root, 'home'), proj: join(root, 'proj'), ctx: join(root, 'proj', '_dream_context') };
  try {
    return { out: runHook(o.cli, s, o.hook, { session_id: SESSION, cwd: s.proj, ...o.payload }), root };
  } finally {
    if (!o.keep) rmSync(root, { recursive: true, force: true });
  }
}

async function hookParts(out: Parts, cli: string | null, superFinished: string): Promise<void> {
  // One fresh scratch per turn kind: each is the first of its session (the full blocks), as the
  // audit's per-turn numbers were taken on a session's first such turn.
  const kinds: Array<[string, string, Record<string, unknown>, Record<string, string>]> = [
    ['session-start', 'session-start', { source: 'startup' }, {}],
    ['owner-develop', 'user-prompt-submit', { prompt: OWNER_PROMPTS['owner-develop'] }, {}],
    ['owner-super', 'user-prompt-submit', { prompt: OWNER_PROMPTS['owner-mac'] }, {}],
    ['owner-super-job', 'user-prompt-submit', { prompt: OWNER_PROMPTS['owner-mac-job'] }, {}],
    ['owner-super-phone', 'user-prompt-submit', { prompt: OWNER_PROMPTS['owner-phone'] }, {}],
    ['owner-super-phone-job', 'user-prompt-submit', { prompt: OWNER_PROMPTS['owner-phone-job'] }, {}],
    ['finished-super', 'user-prompt-submit', { prompt: superFinished }, {}],
    ['finished-notification', 'user-prompt-submit', { prompt: '<task-notification>\n<task-id>bg1</task-id>\n<status>completed</status>\n<summary>Background command "npm test" completed</summary>\n</task-notification>' }, {}],
  ];
  for (const [name, hook, payload, extra] of kinds) {
    const s = scratch();
    try {
      out.set(`hook/${name}`, runHook(cli, s, hook, { session_id: SESSION, cwd: s.proj, ...payload }, extra));
    } finally {
      rmSync(s.root, { recursive: true, force: true });
    }
  }
}

// ─── Whole turns (what the gates feed the model) ────────────────────────────

/** The parts every turn kind is made of, joined in the order Claude reads them. */
export function wholeTurns(p: Parts): Map<string, string[]> {
  return new Map([
    ['super-event (revision held)', ['events/done-silent', 'hook/finished-super']],
    ['super-event awaited', ['events/done-awaited', 'hook/finished-super']],
    ['super owner turn (Mac)', ['hook/owner-super']],
    ['super recap 220', ['events/recap-220']],
    ['develop owner turn', ['hook/owner-develop']],
    ['session start', ['hook/session-start']],
    ['task notification', ['hook/finished-notification']],
    ['super system prompt', ['sys/surface', 'sys/super']],
    ['develop system prompt', ['sys/surface', 'sys/develop']],
  ].map(([k, v]) => [k as string, (v as string[]).filter((n) => p.has(n))]));
}

export async function composeAll(opts: { cli: string | null; hooks: boolean }): Promise<Parts> {
  const out: Parts = new Map();
  await systemParts(out);
  const s = scratch();
  try {
    await eventParts(out, s.ctx);
  } finally {
    rmSync(s.root, { recursive: true, force: true });
  }
  for (const [k, text] of Object.entries(OWNER_PROMPTS)) if (k !== 'owner-develop') out.set(`owner/${k}`, text);
  if (opts.hooks) await hookParts(out, opts.cli, out.get('events/done-silent') ?? '[super events] batch=b items=0');
  return out;
}

export function writeParts(dir: string, parts: Parts): void {
  rmSync(dir, { recursive: true, force: true });
  const manifest: Record<string, number> = {};
  for (const [name, text] of parts) {
    const file = join(dir, `${name}.txt`);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
    manifest[name] = text.length;
  }
  writeFileSync(join(dir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
}

export function readParts(dir: string): Parts {
  const out: Parts = new Map();
  const walk = (d: string): void => {
    for (const n of readdirSync(d).sort()) {
      const p = join(d, n);
      if (statSync(p).isDirectory()) walk(p);
      else if (n.endsWith('.txt')) out.set(relative(dir, p).slice(0, -4), readFileSync(p, 'utf-8'));
    }
  };
  walk(dir);
  return out;
}

/** Parts that differ between two render dirs, under `only` prefixes (all when empty). */
export function diffParts(a: Parts, b: Parts, only: string[] = []): string[] {
  const names = [...new Set([...a.keys(), ...b.keys()])].sort();
  return names.filter((n) => (only.length === 0 || only.some((p) => n.startsWith(p))) && a.get(n) !== b.get(n));
}

export async function main(argv: string[]): Promise<number> {
  const args = argv.filter((a) => a !== '--');
  const at = (k: string): string | null => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] ?? null : null; };
  if (args.includes('--diff')) {
    const i = args.indexOf('--diff');
    const [a, b] = [args[i + 1], args[i + 2]];
    if (!a || !b) { console.error('usage: --diff <dirA> <dirB> [--only prefix,…]'); return 2; }
    const only = (at('--only') ?? '').split(',').filter(Boolean);
    const changed = diffParts(readParts(resolve(a)), readParts(resolve(b)), only);
    console.log(changed.length ? `changed (${changed.length}): ${changed.join(', ')}` : 'NO CHANGE: the gate cannot see this cut');
    return changed.length ? 0 : 1;
  }
  const dir = at('--out');
  if (!dir) { console.error('usage: --out <dir> [--cli <dist/index.js>] [--no-hooks]'); return 2; }
  const parts = await composeAll({ cli: at('--cli') ? resolve(at('--cli')!) : null, hooks: !args.includes('--no-hooks') });
  writeParts(resolve(dir), parts);
  console.log(`wrote ${parts.size} parts to ${dir}`);
  return 0;
}
