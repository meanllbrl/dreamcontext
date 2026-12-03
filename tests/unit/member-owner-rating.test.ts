/**
 * The owner rates a GLOBAL member in its own chat in another project ("kendine 1 yıldız ver"): the
 * member is told how to record it, and the record goes through (owner 2026-12-03: "neden kendilerine
 * puan veremiyorlar"). Fictional project and member only ("Acme", "cce").
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

vi.mock('../../src/lib/agents/scorecard-judge.js', async (orig) => {
  const actual = await orig<typeof import('../../src/lib/agents/scorecard-judge.js')>();
  return { ...actual, spawnScorecardJob: () => {} };
});

import { createGlobalAgent } from '../../src/lib/agents/store.js';
import { registerProject } from '../../src/lib/automations/registry.js';
import { readScorecard } from '../../src/lib/agents/scorecard.js';
import { recordAgentSession } from '../../src/lib/local-store.js';
import { appendOwnerTurn, newOwnerTurnId } from '../../src/lib/owner-words.js';
import { prepareAgentChat } from '../../src/lib/whiteboards/card-chat.js';
import { createProgram } from '../../src/cli/program.js';
import { rateNextStep } from '../../src/cli/commands/agents-scorecard.js';
import { RATE_ALWAYS_RULE } from '../../src/lib/agents/rate-instruction.js';
import { superBriefing } from '../../src/server/chat-modes.js';

const ENV_KEYS = ['HOME', 'CLAUDE_CODE_SESSION_ID', 'DREAMCONTEXT_AGENT_TOOL', 'DREAMCONTEXT_TAB_SESSION', 'CODEX_THREAD_ID'];
const saved: Record<string, string | undefined> = {};
const SID = '7c1d2e3f-aaaa-4bbb-8ccc-123456789abc';
const HIS = "kendine bu cce'de neden canlıya çıkan test uygulamada gözükmüyor konulu 1 yıldız ver, büyük bir 1 yıldız ver kendine durumu açıkla";
let home: string;
let projectRoot: string;
let contextRoot: string;
let cwd: string;

beforeEach(() => {
  cwd = process.cwd();
  for (const k of ENV_KEYS) { saved[k] = process.env[k]; delete process.env[k]; }
  home = realpathSync(mkdtempSync(join(tmpdir(), 'dc-mor-home-')));
  process.env.HOME = home;
  projectRoot = realpathSync(mkdtempSync(join(tmpdir(), 'dc-mor-acme-')));
  contextRoot = join(projectRoot, '_dream_context');
  mkdirSync(join(contextRoot, 'state'), { recursive: true });
  registerProject(projectRoot);
  createGlobalAgent({ slug: 'cce', title: 'CCE · Conversion Engine', prompt: 'You run the fictional Acme conversion tests.' }, { approve: { now: new Date('2026-12-01T09:00:00.000Z') } });
});
afterEach(() => {
  process.chdir(cwd);
  for (const k of ENV_KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  rmSync(projectRoot, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true });
});

async function cli(argv: string[]): Promise<{ code: number; out: string }> {
  const lines: string[] = [];
  const spies = (['log', 'error', 'warn'] as const).map((k) => vi.spyOn(console, k).mockImplementation((...a: unknown[]) => { lines.push(a.join(' ')); }));
  process.exitCode = undefined;
  process.chdir(projectRoot);
  try { await createProgram().parseAsync(argv, { from: 'user' }); } finally { for (const s of spies) s.mockRestore(); }
  const code = process.exitCode ?? 0;
  process.exitCode = undefined;
  return { code, out: lines.join('\n') };
}

/** His chat with the member here: one answer, then his rating message, as the server records it. */
function chat(): void {
  recordAgentSession(projectRoot, 'cce', SID, 'chat', home, new Date('2026-12-03T09:00:00.000Z'));
  const dir = join(home, '.claude', 'projects', '-acme');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${SID}.jsonl`), [
    JSON.stringify({ type: 'user', uuid: 'u1', timestamp: '2026-12-03T09:01:00.000Z', sessionId: SID, message: { role: 'user', content: 'Upsell testi canlıda mı?' } }),
    JSON.stringify({ type: 'assistant', uuid: 'a1', timestamp: '2026-12-03T09:02:00.000Z', sessionId: SID, message: { role: 'assistant', content: [{ type: 'text', text: 'Evet, canlıda.' }] } }),
    JSON.stringify({ type: 'user', uuid: 'u2', timestamp: '2026-12-03T09:10:00.000Z', sessionId: SID, message: { role: 'user', content: HIS } }),
  ].join('\n') + '\n');
  appendOwnerTurn({ at: '2026-12-03T09:10:01.000Z', turn: newOwnerTurnId(), vault: projectRoot, surface: 'agent', via: 'composer', keys: [SID], session: SID, own: HIS }, { home });
  process.env.CLAUDE_CODE_SESSION_ID = SID;
  process.env.DREAMCONTEXT_TAB_SESSION = SID;
}

describe('the owner rates a global member in its own chat in another project', () => {
  it('its briefing tells it that "rate yourself N stars" is HIS rating to record, with the command', () => {
    const prep = prepareAgentChat(contextRoot, 'cce', home);
    expect(prep.ok).toBe(true);
    const brief = prep.ok ? prep.briefing : '';
    expect(brief).toContain('dreamcontext agents rate cce --chat this --stars <his number> --quote "<his exact words>"');
    // "Give yourself 1 star" is his number, never a self-rating it must refuse.
    expect(brief).toContain('"kendine 1 yıldız ver"');
    expect(brief).not.toMatch(/Never rate yourself/);
    // The command is always there and a refusal names the way forward.
    expect(brief).toContain(RATE_ALWAYS_RULE);
  });

  it('the Super is told the command (its refusals carry the Next: line, below)', () => {
    expect(superBriefing(null)).toContain('dreamcontext agents rate <member> --run <its run=>');
  });

  it('`agents rate cce --chat this` records his 1 star on the reply he means, with his words', async () => {
    chat();
    const r = await cli(['agents', 'rate', 'cce', '--chat', 'this', '--stars', '1', '--quote', HIS, '--json']);
    expect(r.out).not.toContain('Error');
    expect(r.code).toBe(0);
    const card = readScorecard(projectRoot, 'cce', home);
    const hit = Object.values(card.card.ratings).find((x) => x.subject === 'chat');
    expect(hit).toMatchObject({ stars: 1, title: 'Upsell testi canlıda mı?' });
  });

  it('a refused rating names the way forward, never a dead end', async () => {
    chat();
    const r = await cli(['agents', 'rate', 'cce', '--chat', 'this', '--stars', '1', '--quote', 'words he never said here at all']);
    expect(r.code).toBe(1);
    expect(r.out).toContain('rate_needs_owner_words');
    expect(r.out).toContain('Next: copy his own words from his message in THIS conversation into --quote');
    // A reply that is not in its chat here: the next step names --chat this / --general.
    const u = await cli(['agents', 'rate', 'cce', '--chat', '0f0f0f0f-aaaa-4bbb-8ccc-123456789abc#1764752520000', '--stars', '1', '--quote', HIS]);
    expect(u.out).toContain('unknown_run');
    expect(u.out).toContain('the same command with --general in place of --run/--chat/--last');
    // Followed as written, the step is accepted (never a second refusal).
    const g = await cli(['agents', 'rate', 'cce', '--general', '--stars', '1', '--quote', HIS]);
    expect(g.out).not.toContain('Error');
    expect(g.code).toBe(0);
    expect(Object.values(readScorecard(projectRoot, 'cce', home).card.ratings).some((x) => x.subject === 'general' && x.stars === 1)).toBe(true);
  });

  it('the owner\'s own terminal gets no agent next-step line', async () => {
    const r = await cli(['agents', 'rate', 'nobody', '--last', '--stars', '1']);
    expect(r.out).toContain('unknown_member');
    expect(r.out).not.toContain('Next:');
    expect(rateNextStep('cce', 'invalid_args')).toBeNull();
  });
});
