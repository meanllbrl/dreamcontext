/**
 * Past chats list every registered tool's sessions (plan gemini-esitlik D15, W4 Lane D): each row
 * carries `tool`, the registry id of the tool it ran on, so the picker resumes it there. A tool
 * the route has no lister of its own for (here a test-only adapter) is read through the neutral
 * history, with its `cwd` checks: another project's session is never listed.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setTestAdapters, type AgentAdapter } from '../../src/lib/agent-runtime/index.js';
import { clearCodexSessionCache } from '../../src/lib/t3-bridge/codex-sessions.js';
import { computeChatSessions } from '../../src/server/routes/agent-chat-sessions.js';

const CODEX_ID = '11111111-1111-4111-8111-111111111111';
const ECHO_ID = 'echo-session-1';
const ECHO_OTHER = 'echo-session-2';

let base = '';
let home = '';
let proj = '';
let other = '';
let echoDir = '';

/** A test-only adapter whose transcripts are neutral JSONL in one flat folder. */
function echoAdapter(dir: string): AgentAdapter {
  return {
    id: 'echo', label: 'Echo', vendor: 'Test', storedIds: [],
    capabilities: { capabilities: { history: { state: 'yes' } }, surfaces: {} },
    accounts: async () => [], models: async () => [], familyOrder: [],
    runHeadless: () => { throw new Error('not in this test'); },
    classify: () => ({ kind: 'success' }),
    history: { sources: () => [dir] },
    permissions: { map: () => ({ refused: 'not in this test' }) },
    text: (s: string) => s,
  } as unknown as AgentAdapter;
}

function echoSession(id: string, cwd: string, said: string[]): void {
  const lines = said.flatMap((t, i) => [
    { type: 'user', sessionId: id, uuid: `${id}-u${i}`, timestamp: '2026-11-30T10:00:00.000Z', cwd, tool: 'echo', message: { role: 'user', content: t } },
    { type: 'assistant', sessionId: id, uuid: `${id}-a${i}`, timestamp: '2026-11-30T10:00:01.000Z', cwd, tool: 'echo', message: { role: 'assistant', content: [{ type: 'text', text: 'ok' }] } },
  ]);
  writeFileSync(join(echoDir, `${id}.jsonl`), lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
}

function codexThread(id: string, cwd: string, said: string): void {
  const dir = join(home, '.codex', 'sessions', '2026', '11', '30');
  mkdirSync(dir, { recursive: true });
  const line = (type: string, payload: unknown) => JSON.stringify({ timestamp: '2026-11-30T10:00:00.000Z', type, payload });
  writeFileSync(join(dir, `rollout-2026-11-30T10-00-00-${id}.jsonl`), [
    line('session_meta', { id, cwd, git: { branch: 'main' } }),
    line('response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: said }] }),
    line('response_item', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'ok' }] }),
  ].join('\n') + '\n');
}

type Row = { id: string; tool: string; title: string };
const list = async (q: Record<string, string> = {}): Promise<Row[]> =>
  ((await computeChatSessions(join(proj, '_dream_context'), q, { home })) as { sessions: Row[] }).sessions;

beforeEach(() => {
  clearCodexSessionCache();
  base = realpathSync(mkdtempSync(join(tmpdir(), 'dc-chat-sessions-all-')));
  home = join(base, 'home');
  proj = join(base, 'proj');
  other = join(base, 'other');
  echoDir = join(base, 'echo-transcripts');
  for (const d of [home, join(proj, '_dream_context', 'state'), other, echoDir]) mkdirSync(d, { recursive: true });
  setTestAdapters([echoAdapter(echoDir)]);
});
afterEach(() => {
  setTestAdapters(null);
  rmSync(base, { recursive: true, force: true });
});

describe('Past chats over every registered tool', () => {
  it('lists a session of a tool with no lister of its own, carrying its registry id', async () => {
    echoSession(ECHO_ID, proj, ['Fix the fictional login page', 'And its footer']);
    const rows = await list();
    const echo = rows.find((r) => r.id === ECHO_ID);
    expect(echo).toMatchObject({ id: ECHO_ID, tool: 'echo', title: 'Fix the fictional login page' });
  });

  it("never lists another project's session", async () => {
    echoSession(ECHO_OTHER, other, ['Somebody else\'s work']);
    expect((await list()).map((r) => r.id)).not.toContain(ECHO_OTHER);
  });

  it('every row carries a tool: Codex rows keep `codex` beside the neutral rows', async () => {
    codexThread(CODEX_ID, proj, 'from codex');
    echoSession(ECHO_ID, proj, ['from echo']);
    const rows = await list();
    expect(rows.every((r) => typeof r.tool === 'string' && r.tool.length > 0)).toBe(true);
    expect(rows.map((r) => [r.id, r.tool]).sort()).toEqual([[CODEX_ID, 'codex'], [ECHO_ID, 'echo']].sort());
  });

  it('a query keeps only the matching neutral rows', async () => {
    echoSession(ECHO_ID, proj, ['Plan the orbit checkout']);
    expect((await list({ q: 'orbit' })).map((r) => r.id)).toContain(ECHO_ID);
    expect((await list({ q: 'nowhere-to-be-found' })).map((r) => r.id)).not.toContain(ECHO_ID);
  });

  it('the Super-only listing has no other-tool rows, as for Codex', async () => {
    echoSession(ECHO_ID, proj, ['from echo']);
    expect(await list({ super: 'only' })).toEqual([]);
  });
});
