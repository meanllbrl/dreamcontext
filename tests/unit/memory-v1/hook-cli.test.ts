/**
 * The hook by memory version through the built CLI (plan hafiza-v2-ayar steps 1, 6).
 * SessionStart: V1 prints 8a99127b4's sleep directive (the four specialists); V2 puts the soul's
 * dc:requires block back and prints neither the block nor the V1 directive. UserPromptSubmit: the
 * standing authorization names the V1 roster on V1 and the coordinator on V2. Stop: records the
 * session on both and creates nothing of V2 on V1.
 *
 * Runs `dist/index.js` (as tests/integration/hook.test.ts does): build first.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runCliWithStdin } from '../../helpers/cli-stdin.js';
import { DEBT_MUST_SLEEP } from '../../../src/lib/sleep-consolidation.js';
import { SLEEP_FLOW_LINE as SLEEP_FLOW_LINE_V1, SUBAGENT_DISPATCH_AUTHORIZATION as AUTH_V1 } from '../../../src/lib/memory-v1/sleep-directives.js';
import { SUBAGENT_DISPATCH_AUTHORIZATION as AUTH_V2 } from '../../../src/lib/sleep-directives.js';
import { RECORDS_REL } from '../../../src/lib/records-store.js';
import { MEMORY_MARK_REL } from '../../../src/lib/memory-version.js';
import { makeVault, PLAIN_SOUL, type Vault } from './_vault.js';
import { assertDistFresh } from './_dist.js';

const CLI = join(__dirname, '..', '..', '..', 'dist', 'index.js');

let v: Vault;

function env(): NodeJS.ProcessEnv {
  const e: NodeJS.ProcessEnv = { ...process.env, HOME: v.home, USERPROFILE: v.home, DREAMCONTEXT_SKILLS_HOOK: '0' };
  for (const k of ['DREAMCONTEXT_CHAT_TAB', 'DREAMCONTEXT_TAB_SESSION', 'DREAMCONTEXT_SPAWNED', 'DREAMCONTEXT_AUTO_SLEEP',
    'DREAMCONTEXT_AUTOMATION_RUN', 'DREAMCONTEXT_AUTOMATION_SLUG', 'DREAMCONTEXT_PROMPT_ONCE', 'CLAUDE_CODE_ENTRYPOINT']) delete e[k];
  return e;
}

function hook(name: string, input: Record<string, unknown>): string {
  return runCliWithStdin(CLI, ['hook', name], JSON.stringify(input), { cwd: v.project, env: env(), timeout: 20_000, withStderr: true });
}

function writeSleep(state: Record<string, unknown>): void {
  writeFileSync(join(v.root, 'state', '.sleep.json'), JSON.stringify({ sessions: [], bookmarks: [], triggers: [], knowledge_access: {}, dashboard_changes: [], ...state }));
}

/** Background sleep off on this Mac: a V2 Stop never starts a cycle in the test. */
function autoSleepOff(): void {
  writeFileSync(join(v.root, 'state', '.brain-local.json'), JSON.stringify({ autoSleep: { enabled: false } }));
}

beforeEach(() => {
  v = makeVault('hook');
  v.soul(PLAIN_SOUL);
});

afterEach(() => v.cleanup());

// These run the built CLI: a build older than the source fails every case with the reason.
beforeAll(() => assertDistFresh());

describe('SessionStart', () => {
  it('V1: the must-sleep directive is 8a99127b4\'s, the soul is untouched, no mark is written', () => {
    writeSleep({ debt: DEBT_MUST_SLEEP + 1 });
    const out = hook('session-start', { session_id: 'mv1-s1', source: 'startup', transcript_path: '/tmp/mv1-s1.jsonl' });
    expect(out).toContain('The project soul body line.');
    expect(out).toContain(SLEEP_FLOW_LINE_V1);
    expect(readFileSync(join(v.root, 'core', '0.soul.md'), 'utf-8')).toBe(PLAIN_SOUL);
    expect(existsSync(join(v.root, MEMORY_MARK_REL))).toBe(false);
    expect(existsSync(join(v.root, RECORDS_REL))).toBe(false);
  });

  it('V2: the dc:requires block is written back into the soul and never shown', () => {
    v.v2();
    writeSleep({ debt: DEBT_MUST_SLEEP + 1 });
    const out = hook('session-start', { session_id: 'mv2-s1', source: 'startup', transcript_path: '/tmp/mv2-s1.jsonl' });
    expect(out).toContain('The project soul body line.');
    expect(out).not.toContain('dc:requires');
    expect(out).not.toContain(SLEEP_FLOW_LINE_V1);
    const soul = readFileSync(join(v.root, 'core', '0.soul.md'), 'utf-8');
    expect(soul).toContain('<!-- dc:requires -->');
    // A second start writes nothing more.
    hook('session-start', { session_id: 'mv2-s2', source: 'startup', transcript_path: '/tmp/mv2-s2.jsonl' });
    expect(readFileSync(join(v.root, 'core', '0.soul.md'), 'utf-8')).toBe(soul);
  });
});

describe('UserPromptSubmit', () => {
  it('V1: the standing authorization names the four specialists', () => {
    writeSleep({ debt: 0 });
    const out = hook('user-prompt-submit', { session_id: 'mv1-p1', prompt: 'what does the soul say about the project' });
    expect(out).toContain(AUTH_V1.slice(0, 120));
    expect(out).not.toContain('sleep-coordinator');
  });

  it('V2: the standing authorization names the coordinator', () => {
    v.v2();
    writeSleep({ debt: 0 });
    const out = hook('user-prompt-submit', { session_id: 'mv2-p1', prompt: 'what does the soul say about the project' });
    expect(out).toContain(AUTH_V2.slice(0, 120));
    expect(out).not.toContain('sleep-tasks / sleep-state');
  });
});

describe('Stop', () => {
  it('V1: records the session and creates nothing of V2', () => {
    writeSleep({ debt: 0 });
    hook('stop', { session_id: 'mv1-stop', transcript_path: '/tmp/mv1-stop.jsonl', last_assistant_message: 'done', hook_event_name: 'Stop' });
    const state = JSON.parse(readFileSync(join(v.root, 'state', '.sleep.json'), 'utf-8')) as { sessions: Array<{ session_id: string }> };
    expect(state.sessions.map((s) => s.session_id)).toContain('mv1-stop');
    expect(existsSync(join(v.root, MEMORY_MARK_REL))).toBe(false);
    expect(existsSync(join(v.root, RECORDS_REL))).toBe(false);
  });

  it('V2: records the session', () => {
    v.v2();
    autoSleepOff();
    writeSleep({ debt: 0 });
    hook('stop', { session_id: 'mv2-stop', transcript_path: '/tmp/mv2-stop.jsonl', last_assistant_message: 'done', hook_event_name: 'Stop' });
    const state = JSON.parse(readFileSync(join(v.root, 'state', '.sleep.json'), 'utf-8')) as { sessions: Array<{ session_id: string }> };
    expect(state.sessions.map((s) => s.session_id)).toContain('mv2-stop');
  });
});
