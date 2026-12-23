/**
 * The chat spawn and the AI Team (task super-agent-isi-bolerken-…, plan r8 §A/§D): the Super Agent
 * gets its own `## Your AI Team` block and no `--agents`; a resumed or compacted Super gets the
 * block on the owner's next message once per change; an ordinary tab gets the routing rule; a
 * Super's child keeps today's wording; DREAMCONTEXT_TEAM_ROUTE is set on every spawn.
 */
import { eventsPromptRules } from '../../src/lib/super/event-rules.js';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';
import { LEARN_CORE, LEARN_WHEN } from '../../src/lib/learn-instruction.js';


vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { tmpdir } = require('node:os') as typeof import('node:os');
  process.env.HOME = mkdtempSync(`${tmpdir()}/chat-team-block-home-`);
});

const spawned: Array<{ child: FakeChild; script: string; env: Record<string, string | undefined> }> = [];

class FakeChild extends EventEmitter {
  stdin = { write: vi.fn(), end: vi.fn(), on: vi.fn() };
  stdout = new EventEmitter();
  stderr = new EventEmitter();
  kill = vi.fn();
  pid = 4250;
}

vi.mock('node:child_process', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:child_process')>();
  return {
    ...real,
    spawn: vi.fn((_shell: string, args: string[], opts?: { env?: Record<string, string | undefined> }) => {
      const child = new FakeChild();
      // win32 spawns the chat's claude directly (argv starts with -p, chatSpawnCommand): present it
      // as the POSIX login-shell script these tests read.
      const script = process.platform === 'win32' && args?.[0] !== '-ilc'
        ? `exec claude ${args.map((x) => `"${x}"`).join(' ')}`
        : String(args?.[1] ?? '');
      spawned.push({ child, script, env: opts?.env ?? {} });
      return child as unknown as import('node:child_process').ChildProcess;
    }),
  };
});
// A single-account machine: `maybeSwitchAccount` never probes or holds.
vi.mock('../../src/lib/claude-accounts.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/lib/claude-accounts.js')>();
  return { ...real, listClaudeAccounts: vi.fn(() => []) };
});
vi.mock('../../src/lib/claude-limit-rejections.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/lib/claude-limit-rejections.js')>();
  return { ...real, readAccountRejections: vi.fn(() => ({})) };
});
vi.mock('../../src/lib/claude-usage-probe.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/lib/claude-usage-probe.js')>();
  const probe = vi.fn(async () => ({ status: 'healthy-unmeasured', reason: 'test' }));
  return { ...real, probeAccountUsage: probe, probeAccountForDecision: probe };
});

const { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } = await import('node:fs');
const { tmpdir } = await import('node:os');
const { join } = await import('node:path');
const { startChatSession } = await import('../../src/server/routes/agent-chat.js');
const { _resetChatRegistry } = await import('../../src/lib/assistant/chat-registry.js');
const { SUPER_STATE_REL, readSuperState, resetSuperIndex } = await import('../../src/lib/super/store.js');
const { emptySuperState } = await import('../../src/lib/super/types.js');
const { _resetSuperInbox } = await import('../../src/lib/super/inbox.js');
const { cpSync } = await import('node:fs');
const { homedir } = await import('node:os');
const { getAutomation } = await import('../../src/lib/automations/store.js');
const { approveAutomation } = await import('../../src/lib/automations/registry.js');
const { ORBIT_FIXTURE, TEAM_OVERLAY } = await import('../../eval/super-team-routing/setup.js');
const { SUPER_BRIEF_MARKER, SUPER_ORCHESTRATION_GUIDE_PATH, superBriefing } = await import('../../src/server/chat-modes.js');

class FakeWs extends EventEmitter {
  OPEN = 1;
  readyState = 1;
  send = vi.fn();
  close = vi.fn();
}

const SUPER = '11111111-2222-4333-8444-555555555555';
const CHILD = '66666666-7777-4888-8999-aaaaaaaaaaaa';
let project: string;
let root: string;

async function record(state: Record<string, unknown>): Promise<void> {
  writeFileSync(join(root, SUPER_STATE_REL), JSON.stringify({ ...emptySuperState(), session: SUPER, ...state }));
  await readSuperState(root);
}

function start(o: { sessionId: string; mode: string; bypass?: boolean; resumeId?: string; leanMcp?: string[] }) {
  const ws = new FakeWs();
  startChatSession(ws as unknown as import('ws').WebSocket, project, {
    bypass: o.bypass ?? false, sessionId: o.sessionId, resumeId: o.resumeId ?? '', model: '', effort: '', initialPrompt: '', deferPrompt: false,
    account: '', mode: o.mode as never, vault: 'acme', ...(o.leanMcp ? { leanMcp: o.leanMcp } : {}),
  });
  return { ws, ...spawned[spawned.length - 1] };
}

/** Every user frame the child's stdin received, as its content blocks' texts. */
function userFrames(child: FakeChild): string[][] {
  return child.stdin.write.mock.calls
    .map(([chunk]) => { try { return JSON.parse(String(chunk)); } catch { return null; } })
    .filter((f) => f?.type === 'user')
    .map((f) => (f.message.content as Array<{ text: string }>).map((b) => b.text));
}
const owner = (ws: FakeWs, text: string) => ws.emit('message', JSON.stringify({ type: 'user', text }));


const SUPER_ID = SUPER;
let teamOn = false;
/** The eval's Orbit fixture, its team approved in this HOME (Atlas not). */
function orbit(team: boolean): void {
  cpSync(ORBIT_FIXTURE, project, { recursive: true });
  if (!team) return;
  cpSync(TEAM_OVERLAY, project, { recursive: true });
  for (const slug of ['ledger', 'probe', 'lookout']) approveAutomation(project, getAutomation(root, slug)!, new Date());
  teamOn = true;
}
const argvOf = (script: string): string[] => [...script.matchAll(/"([^"]*)"|'([^']*)'/g)].map((m) => m[1] ?? m[2]);
function briefingOf(script: string): string {
  const a = argvOf(script);
  const i = a.indexOf('--append-system-prompt-file');
  return i >= 0 ? readFileSync(a[i + 1], 'utf-8') : '';
}
const agentsArg = (script: string): boolean => argvOf(script).includes('--agents');
/** A transcript claude would resume: its system-prompt snapshot (a Super born before this change). */
function transcript(id: string, systemPrompt: string, extra: string[] = []): void {
  const dir = join(homedir(), '.claude', 'projects', 'x');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${id}.jsonl`), [JSON.stringify({ type: 'attachment', attachment: { type: 'prompt_snapshot', systemPrompt } }), ...extra].join('\n') + '\n');
}
const lastFrame = (proc: FakeChild): string[] => { const f = userFrames(proc); return f[f.length - 1] ?? []; };

beforeEach(() => {
  spawned.length = 0;
  teamOn = false;
  project = mkdtempSync(join(tmpdir(), 'chat-team-block-proj-'));
  root = join(project, '_dream_context');
  mkdirSync(join(root, 'state'), { recursive: true });
  _resetChatRegistry();
  resetSuperIndex();
  _resetSuperInbox();
});
afterEach(() => {
  while (spawned.length) spawned.shift()!.child.emit('close', 0);
  _resetSuperInbox();
  rmSync(project, { recursive: true, force: true });
  rmSync(join(homedir(), '.claude'), { recursive: true, force: true });
});

describe('the Super Agent\'s spawn: its own team block, no --agents, the super route', () => {
  it('a project with a team: one ## Your AI Team block, no generic roster, no --agents, DREAMCONTEXT_TEAM_ROUTE=super', { timeout: 30_000 }, async () => {
    orbit(true);
    await record({ enabled: true });
    const { script, env } = start({ sessionId: SUPER_ID, mode: 'super' });
    const brief = briefingOf(script);
    expect(brief.match(/^## Your AI Team <!-- fp=[0-9a-f]{12} -->$/gm)).toHaveLength(1);
    expect(brief).not.toMatch(/^## This project's agents/m);
    expect(brief).toContain('- `ledger` Ledger · ready:');
    expect(brief).toContain('- `atlas` Atlas · needs approval:');
    expect(agentsArg(script)).toBe(false);
    expect(env.DREAMCONTEXT_TEAM_ROUTE).toBe('super');
  });

  it('a team-less project: no block, no --agents, no roster', { timeout: 30_000 }, async () => {
    orbit(false);
    await record({ enabled: true });
    const { script, env } = start({ sessionId: SUPER_ID, mode: 'super' });
    const brief = briefingOf(script);
    expect(brief).not.toContain('Your AI Team <!--');
    expect(brief).not.toMatch(/^## This project's agents/m);
    expect(agentsArg(script)).toBe(false);
    expect(env.DREAMCONTEXT_TEAM_ROUTE).toBe('super');
  });

  it('a fresh Super holds its team: the next owner message carries no <super-team>; a changed team rides once', { timeout: 30_000 }, async () => {
    orbit(true);
    await record({ enabled: true });
    const { ws, child: proc } = start({ sessionId: SUPER_ID, mode: 'super' });
    owner(ws, 'hello');
    await vi.waitFor(() => expect(userFrames(proc)).toHaveLength(1), { timeout: 10_000 });
    expect(lastFrame(proc).some((t) => t.startsWith('<super-team'))).toBe(false);
    // Atlas approved since: the team changed.
    approveAutomation(project, getAutomation(root, 'atlas')!, new Date());
    owner(ws, 'and now?');
    await vi.waitFor(() => expect(userFrames(proc)).toHaveLength(2), { timeout: 10_000 });
    const team = lastFrame(proc).filter((t) => t.startsWith('<super-team fp='));
    expect(team).toHaveLength(1);
    expect(team[0]).toContain('- `atlas` Atlas · ready:');
    owner(ws, 'again');
    await vi.waitFor(() => expect(userFrames(proc)).toHaveLength(3), { timeout: 10_000 });
    expect(lastFrame(proc).some((t) => t.startsWith('<super-team'))).toBe(false);
    // A `/clear` starts a conversation on the SPAWN's prompt (the old team): the new one rides again (review E3).
    owner(ws, '/clear');
    await vi.waitFor(() => expect(userFrames(proc)).toHaveLength(4), { timeout: 10_000 });
    expect(lastFrame(proc)).toEqual(['/clear']);
    owner(ws, 'fresh conversation');
    await vi.waitFor(() => expect(userFrames(proc)).toHaveLength(5), { timeout: 10_000 });
    expect(lastFrame(proc).filter((t) => t.startsWith('<super-team fp=') && t.includes('- `atlas` Atlas · ready:'))).toHaveLength(1);
  });

  it('resume -> compaction -> the next owner message: a Super born before the change gets the block, again after a compaction', { timeout: 30_000 }, async () => {
    orbit(true);
    await record({ enabled: true });
    const RESUMED = '22222222-3333-4444-8555-666666666666';
    transcript(RESUMED, `${SUPER_BRIEF_MARKER}\n## This project's agents\n- \`ledger\` Ledger: …`);
    const { ws, child: proc } = start({ sessionId: RESUMED, mode: 'super', resumeId: RESUMED });
    owner(ws, "What's this month's revenue?");
    await vi.waitFor(() => expect(userFrames(proc)).toHaveLength(1), { timeout: 10_000 });
    const first = lastFrame(proc);
    expect(first[0]).toBe("What's this month's revenue?");
    expect(first.filter((t) => /^<super-team fp=[0-9a-f]{12}>\n## Your AI Team/.test(t))).toHaveLength(1);
    owner(ws, 'next');
    await vi.waitFor(() => expect(userFrames(proc)).toHaveLength(2), { timeout: 10_000 });
    expect(lastFrame(proc).some((t) => t.startsWith('<super-team'))).toBe(false);
    proc.stdout.emit('data', Buffer.from(`${JSON.stringify({ type: 'system', subtype: 'compact_boundary' })}\n`));
    owner(ws, 'after the compaction');
    await vi.waitFor(() => expect(userFrames(proc)).toHaveLength(3), { timeout: 10_000 });
    expect(lastFrame(proc).filter((t) => t.startsWith('<super-team fp='))).toHaveLength(1);
  });

  it('a resumed team-less Super never gets a <super-team> block', { timeout: 30_000 }, async () => {
    orbit(false);
    await record({ enabled: true });
    const RESUMED = '33333333-3333-4444-8555-666666666666';
    transcript(RESUMED, 'born before, no team');
    const { ws, child: proc } = start({ sessionId: RESUMED, mode: 'super', resumeId: RESUMED });
    owner(ws, 'hello');
    await vi.waitFor(() => expect(userFrames(proc)).toHaveLength(1), { timeout: 10_000 });
    expect(lastFrame(proc).some((t) => t.startsWith('<super-team'))).toBe(false);
  });
});

describe('the other chats', () => {
  it('an ordinary Chat tab: --agents and the routing rule, DREAMCONTEXT_TEAM_ROUTE=offer', { timeout: 30_000 }, async () => {
    orbit(true);
    const { script, env } = start({ sessionId: CHILD, mode: 'basic' });
    const brief = briefingOf(script);
    expect(agentsArg(script)).toBe(true);
    expect(brief).toContain('say in one line which agent knows it best and offer to ask it');
    expect(env.DREAMCONTEXT_TEAM_ROUTE).toBe('offer');
  });

  it('a Super Agent\'s child keeps today\'s wording byte for byte and gets no route', { timeout: 30_000 }, async () => {
    orbit(true);
    const { script, env } = start({ sessionId: CHILD, mode: 'basic', leanMcp: [] });
    const brief = briefingOf(script);
    const frozen = readFileSync(join(__dirname, '..', '..', 'eval', 'super-team-routing', 'frozen', 'roster.md'), 'utf-8');
    // A Super's delegated child gets the frozen rule text without the per-agent lines: the agent
    // listing already names each agent (plan baslangic-baglami D7, `ruleOnly`).
    const rule = frozen.slice(0, frozen.indexOf('\n- `'));
    expect(rule.startsWith("## This project's agents\n")).toBe(true);
    expect(brief.endsWith(rule)).toBe(true);
    expect(brief).not.toContain('- `ledger`');
    expect(brief).not.toContain('offer to ask it');
    expect(env.DREAMCONTEXT_TEAM_ROUTE).toBe('');
  });

  it('a team-less ordinary tab: no roster, no route', { timeout: 30_000 }, async () => {
    orbit(false);
    const { script, env } = start({ sessionId: CHILD, mode: 'basic' });
    expect(agentsArg(script)).toBe(false);
    expect(env.DREAMCONTEXT_TEAM_ROUTE).toBe('');
  });
});

describe('T07: a team-less Super\'s spawn prompt differs from the frozen 0.36.1 one only by the AI Team bullet and the brief rev', () => {
  it('the exact diff', () => {
    const before = readFileSync(join(__dirname, '..', '..', 'eval', 'super-team-routing', 'frozen', 'super-briefing.md'), 'utf-8').split('\n');
    const after = superBriefing(SUPER_ORCHESTRATION_GUIDE_PATH).split('\n');
    // The two lines rewrapped around `[About card …]` (rev 24) are pinned in super-briefing.
    const card = (l: string) => /is him replying to that message[:,]$|^`quote:` is a pointer|^`\[About card @card:<id>\]` to a card passage/.test(l);
    // talimat-yuku C2b-d: the stage and arrange lookup moved word for word into the guide's §8;
    // a line that lives there now moved, it did not go (nothing-lost `briefings` proves the rest).
    const norm = (s: string) => s.replace(/\s+/g, ' ').trim();
    const guide = norm(readFileSync(join(__dirname, '..', '..', 'skill', 'references', 'super-orchestration.md'), 'utf-8'));
    const moved = (l: string) => norm(l).length > 20 && guide.includes(norm(l));
    const gone = before.filter((l) => !after.includes(l) && !card(l) && !moved(l));
    // talimat-yuku C1: the event rules every note used to carry, now once in `## Events`; pinned by
    // super-event-forms.test.ts.
    const events = new Set(eventsPromptRules().split('\n'));
    const added = after.filter((l) => !before.includes(l) && !card(l) && !events.has(l));
    // The AI Team bullet and the rev are this test's subject; the other lines are the 0.36.2
    // branches merged on top (plan summary, global members, `origin=<ref>`), each pinned by its own test.
    expect(gone).toEqual([
      // rev 53 (2026-11-18, soru-azaltma): a choice only HE can make; no line says a question waits
      // (so "Write nothing between tool calls" is back to the frozen wording and left this list).
      'hashes, paths and commands only when he asks; never switch subject mid-message; a choice you',
      'need from him goes in a `super ask` card, never only as a question in your text (it slips by',
      expect.stringContaining('unseen): the text says in one line that a question waits.'),
      // rev 58 (2026-11-21, super-sessiz-kalmaz): while he waits, what is still running, never with a time guess.
      expect.stringContaining('what is still running, never with a time: estimates are guesses.'),
      // rev 41 (2026-11-12, gece-duzeltme B7): the guide is lookup only (its delegate line is back to the
      // frozen wording, the no-task rule moved to its own bullet).
      '- Before you split work, read the orchestration guide: .claude/skills/dreamcontext/references/super-orchestration.md.',
      // kitup-kokler (2026-12-19): `--target live|test|device|draft` joined the delegate options line.
      '  (`--mode plan|develop`, `--task <slug>`). Keep your own turns short; end your turn after delegating.',
      // rev 59 (2026-11-22, iyilesme-360 D19): the effort rows now name `--risk` and the refusals.
      '- Effort: plan `high`; `xhigh` only for a critical plan whose risk is edge cases (contract, money,',
      '  data migration, security design), never develop. Develop `medium`; `high` for security, money',
      '  or data migration. Merge, build, install, brain chores: `--model sonnet` `medium`; support,',
      // 2026-11-26 (uyku-cocugu-izni): the Sleep child line now follows it on the same line.
      expect.stringContaining('  analysis, content `medium`.'),
      // 2026-12-13 (slowness, 7caa63ecc): the merge line now goes on "Ship each to his Mac as it finishes".
      '  Combine finished branches with `dreamcontext super merge <child…> --into <topic>`. Never',
      // 2026-11-12 (super-push-red): the push line now says a push his own message named is the child's (`--outward`).
      '  `git push` and never merge into the default branch yourself (the owner does).',
      // talimat-yuku C2d (2026-12-19 cut): the ask verb row rewrapped where the card's kinds are named once.
      expect.stringContaining('- Ask him with `dreamcontext super ask --json'),
      expect.stringContaining('--title … --description … --option "label::what it does"`'),
      expect.stringContaining('Never AskUserQuestion: it locks your turn. Say'),
      expect.stringContaining("in that turn's text, in one line, that a question waits, and end it;"),
      // rev 30 (2026-11-06, owed ledger): only a child's question waits behind his card.
      '  `[super answer] …`, what came in meanwhile as `<super-while-you-asked>`: answer him, then',
      // 2026-11-11 (telegram-resim-adlari): the line now goes on, only a tap or a message about the card closes it.
      '  take those one at a time.',
      '  `super resume <child>` reopens it); `--idle` lists idle ones; `--force` only if the owner asked.',
      '- The AI Team (`dreamcontext agents list`): `super team ask <member> "<job>"` hands an approved',
      '  member recurring or field work in its own thread; `super state` shows how it goes.',
      // 2026-11-08 (model-secimi): the handoff line also says a working style never fixes a model.
      expect.stringContaining('handoff) reads that file first, then `super state`.'),
      expect.stringContaining('His Agenda card is YOUR notepad'),
      // 2026-11-27 (ajanda-bayat-bekleyen): a Waiting line about a running job is `--for <child>`.
      expect.stringContaining('- `super note add now "<what you are doing>"` (`--for <child>` or `delegate --note`: Done by'),
      expect.stringContaining('  itself when that job ends), `add waiting "<what you need from him>"`'),
      '  `super note done <id>` when it finished or he gave it, `drop <id>` when it no longer holds,',
      '  `keep <id>` for a stale line that holds. His open questions show there by themselves.',
      "- Done holds today's; a past day's go by themselves. New work: `super note clear`. Write a",
      '  day or date, never "today"/"tomorrow". Recap, handover, fresh session: read the pad in',
      '  `super state`, close what he did or no longer holds.',
      // talimat-yuku C2d (2026-12-19 cut): the agenda "another line" row rewrapped.
      expect.stringContaining('never do it for him. About another line, your open question stays open'),
      expect.stringContaining('it anyway, `dreamcontext super queue done <ask id>`. Several lines'),
      // 2026-11-15 (filmstrip-varsayilan): the default layout line now says filmstrip over grid.
      '(1 spotlight, 2 compare, 3-4 grid, 5-8 filmstrip, 2+ clips filmstrip; a page with its child\'s chat: review).',
      // 2026-11-27 (panel-tarayici-akici): an address opens as a tab of his browser; only a file page floats.
      'A page (`open web`) opens side by side, then floats large.',
      // rev 53 (2026-11-18, soru-azaltma): a child's question is the Super's first; the bullet is rewritten whole.
      "- A child's QUESTION: answer it with `dreamcontext super answer <child> <question id> \"<option>\"`",
      '  only when the brief and the project settle it; one marked `shown=owner` is already on his',
      '  bar: else leave it, silent. Otherwise escalate ONE clear question:',
      '  `dreamcontext super queue ask <item> "<question>"`.',
      // 2026-11-02 (rev 28): a Bypass child's leftover permission is the Super's to decide.
      '- Permission requests never reach you: the owner answers them. Never try to.',
      // rev 39 (2026-11-11, sahip-karti-yerinde): the event=owner bullet, rewritten in place (same 4 rows).
      '- `event=owner`: a child stopped on something only HE can do (a sign-in or command to run',
      '  himself, a key, a checklist). It is not done; it is first on his Waiting on you list. Tell him',
      '  at once, even in an event turn: which job, what to do. Never do it for him; did he do it another',
      '  way, `super queue done <item>`.',
      // rev 53: a question the Super escalates is its card alone, no line in the event turn.
      '- He sees an event turn as one line: write no text there but a reply if he wrote to you, the',
      expect.stringContaining('  question you escalate, a job waiting on him, and, when an event says `awaited=owner`'),
      '  every one, the second and later too.',
      // kitup-kokler (2026-12-19): a job short of its target= is not done; the Done line was rewritten.
      "- Done: use the result and end the child if its job is finished. Handover: write each child's",
      // 2026-11-27 (panel-tarayici-akici): a child's pinned dev server opens as a tab of his browser.
      "- The server opens a child's dev-server site and its live browser as cards by itself; you see",
      '  them in `super state`. Do not reopen or describe them. A child says its dev server runs but',
      '  did not pin it: `super open web <url>`.',
      // rev 67 (2026-12-13, sesli-cevap-her-yerde): a typed message is no longer "only read on screen".
      'sentences, any detail on a card. Every other message, typed or dictated, is only read on screen:',
      'give it your usual reply, as long as it needs.',
      expect.stringContaining('<super-brief rev=16>'),
    ]);
    // 2026-12-19 (talimat-yuku cut over 10ca0c092): the hand list of every added line (and the +N line
    // count beside it) became this golden: two branches' hand lists no longer merged into one true list.
    // Each added line is pinned by its own test; the golden pins that nothing else moved. Regenerate with
    // DC_GOLDEN_WRITE=1 and read its diff: every new line there needs a reason in the commit.
    const ADDED = join(__dirname, '..', 'fixtures', 'super-briefing-0361-added.json');
    if (process.env.DC_GOLDEN_WRITE === '1') writeFileSync(ADDED, `${JSON.stringify(added, null, 1)}\n`, 'utf-8');
    expect(added).toEqual(JSON.parse(readFileSync(ADDED, 'utf-8')));
  });
});
