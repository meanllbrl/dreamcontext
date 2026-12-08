/**
 * `memory recall --judge` on the REAL built CLI with a stub judge (no network, no paid call): a judge that
 * picks a file prints the judged answer; a judge that picks nothing hands the agent the ranked list, in
 * text and in JSON, never an empty "nothing in memory" (the ranked list had hits: the judge only runs on
 * candidates).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SUBJECT_DOC } from '../helpers/recall-regression-fixtures.js';

const CLI = join(__dirname, '..', '..', 'dist', 'index.js');
const QUERY = 'Northwind invoice export ledger';

let project: string;
let home: string;

beforeEach(() => {
  project = mkdtempSync(join(tmpdir(), 'dc-recall-judge-'));
  home = mkdtempSync(join(tmpdir(), 'dc-recall-judge-home-'));
  const ctx = join(project, '_dream_context');
  for (const d of ['core', 'knowledge/features', 'state']) mkdirSync(join(ctx, d), { recursive: true });
  writeFileSync(join(ctx, 'core', '0.soul.md'), '---\nname: test\n---\nTest soul.');
  writeFileSync(join(ctx, 'state', '.sleep.json'), JSON.stringify({ debt: 0, sessions: [], bookmarks: [], triggers: [], knowledge_access: {}, dashboard_changes: [] }));
  writeFileSync(join(ctx, SUBJECT_DOC.rel), SUBJECT_DOC.body);
});

afterEach(() => {
  rmSync(project, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true });
});

function recall(judgeAnswer: string, ...extra: string[]): { stdout: string; stderr: string } {
  const bin = join(home, `judge-${Math.random().toString(36).slice(2)}.sh`);
  writeFileSync(bin, `#!/bin/sh\ncat > /dev/null\nprintf '%s' '${JSON.stringify({ result: judgeAnswer, total_cost_usd: 0.004, is_error: false })}'\n`);
  chmodSync(bin, 0o755);
  const env: NodeJS.ProcessEnv = {
    ...process.env, HOME: home, DREAMCONTEXT_VERSION_CHECK: '0', DREAMCONTEXT_RECALL_MODE: 'haiku',
    DREAMCONTEXT_RECALL_JUDGE: 'on', DREAMCONTEXT_RECALL_JUDGE_BIN: bin, NO_COLOR: '1',
  };
  delete env.DREAMCONTEXT_CHAT_TAB;
  delete env.DREAMCONTEXT_TAB_SESSION;
  const r = spawnSync(process.execPath, [CLI, 'memory', 'recall', QUERY, '--judge', ...extra], { cwd: project, env, encoding: 'utf8', timeout: 30_000 });
  return { stdout: r.stdout, stderr: r.stderr };
}

// The stub judge is a #!/bin/sh script, which Windows cannot spawn.
describe.skipIf(process.platform === 'win32')('memory recall --judge', () => {
  it('control: a judge that picks the file prints the judged answer with its reason', () => {
    const { stdout } = recall('c0: the export doc\n{"c0": 2}', '--plain');
    expect(stdout).toContain('Recall (judged');
    expect(stdout).toContain(`[must] ${SUBJECT_DOC.rel}`);
  });

  it('a judge that picks nothing prints the ranked list, never an empty answer', () => {
    const { stdout, stderr } = recall('{}', '--plain');
    expect(stdout).not.toContain('Recall (judged');
    expect(stdout).not.toMatch(/Nothing in memory answers/);
    expect(stdout).toContain(SUBJECT_DOC.rel);
    expect(stderr).toMatch(/--judge: nothing picked/);
  });

  it('the same in JSON: the ranked hits, not an empty judged list', () => {
    const { stdout } = recall('{}', '--json');
    const j = JSON.parse(stdout) as { judged?: boolean; hits: Array<{ path?: string; relPath?: string; slug?: string }> };
    expect(j.judged).toBeUndefined();
    expect(j.hits.length).toBeGreaterThan(0);
    expect(JSON.stringify(j.hits)).toContain('northwind-invoice-export');
  });
});
