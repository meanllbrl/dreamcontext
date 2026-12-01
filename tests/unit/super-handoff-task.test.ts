/**
 * In a Super Agent session the context-handoff nudge sends the super to its OWN handoff file
 * through `dreamcontext super handoff`, never to a task (task super-agent-devrini-…; the owner,
 * 2026-10-22: "Super agent'a task açılmamalı"). A non-super session's nudge is unchanged.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { maybeNudge, renderNudge, writeHandoffRecord } from '../../src/lib/context-watch.js';
import { superChildContext, superHandoffContext } from '../../src/lib/super/handoff-task.js';
import * as handoffTask from '../../src/lib/super/handoff-task.js';
import { SUPER_STATE_REL } from '../../src/lib/super/store.js';
import { resolveContextHandoff } from '../../src/lib/setup-config.js';

const SUPER = '11111111-2222-3333-4444-555555555555';
const SES = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
let projectRoot: string;
let contextRoot: string;

const task = (slug: string, name: string, status: string, updated: string) =>
  writeFileSync(join(contextRoot, 'state', `${slug}.md`), `---\nname: '${name}'\nstatus: ${status}\nupdated_at: '${updated}'\ntags: []\n---\n\n## Why\nx\n`);
const superRecord = (enabled: boolean) => writeFileSync(join(contextRoot, SUPER_STATE_REL), JSON.stringify({
  session: SUPER, enabled,
  children: { c1: { sessionId: 'c1', task: 'odev-ver-akisi' }, c2: { sessionId: 'c2' }, c3: { sessionId: 'c3', endedAt: 5 } },
}));

beforeEach(() => {
  projectRoot = mkdtempSync(join(tmpdir(), 'dc-super-handoff-'));
  contextRoot = join(projectRoot, '_dream_context');
  mkdirSync(join(contextRoot, 'state'), { recursive: true });
  writeFileSync(join(contextRoot, 'state', '.config.json'), JSON.stringify({ platforms: [], packs: [], multiProduct: false, setupVersion: '1', contextHandoff: { enabled: true, nudgeAt: 3000, remindEvery: 2000, child: { nudgeAt: 3000, remindEvery: 2000 } } }));
  superRecord(true);
  // Three open tasks, one of which reads like a coordination list: none of them is the super's.
  task('odev-ver-akisi', 'Ödev Ver akışı', 'in_progress', '2026-10-21');
  task('giris-ekrani-duzeltmesi', 'Giriş ekranı düzeltmesi', 'in_progress', '2026-10-20');
  task('super-koordinasyon', 'Super koordinasyon', 'in_progress', '2026-10-22');
});
afterEach(() => rmSync(projectRoot, { recursive: true, force: true }));

function nudge(env: Record<string, string>, session = SES): string | null {
  const p = join(projectRoot, 't.jsonl');
  writeFileSync(p, `${JSON.stringify({ message: { usage: { cache_read_input_tokens: 3500 } } })}\n`);
  return maybeNudge(contextRoot, { transcript_path: p, session_id: session }, env as never);
}

describe('the super session\'s handoff nudge', () => {
  it('names `super handoff` and the file, lists live children, and names no task at all', () => {
    const text = nudge({ DREAMCONTEXT_TAB_SESSION: SUPER })!;
    expect(text).toContain('dreamcontext super handoff --done');
    expect(text).toContain('_dream_context/state/.super/handoff.md');
    expect(text).toContain('your handoff file');
    expect(text).toContain('c1, c2');
    expect(text).not.toContain('c3');
    expect(text).not.toContain('tasks handoff');
    expect(text).not.toContain('tasks create');
    expect(text).not.toContain('super-koordinasyon');
  });

  it('a session that is nobody\'s child keeps the newest active task, byte-identical to the plain renderer', () => {
    const text = nudge({ DREAMCONTEXT_TAB_SESSION: 'dddddddd-bbbb-cccc-dddd-eeeeeeeeeeee' }, 'cccccccc-bbbb-cccc-dddd-eeeeeeeeeeee')!;
    expect(text).toContain('dreamcontext tasks handoff super-koordinasyon');
    expect(text).not.toContain('Super Agent');
    expect(text).toBe(renderNudge(3500, resolveContextHandoff({ enabled: true, nudgeAt: 3000, remindEvery: 2000 }), 'super-koordinasyon'));
  });

  // Field 2026-11-08: a child at 662k was told to hand off into the brain's newest in-progress task,
  // somebody else's job, while its own task sat on its super record.
  it('a child names ITS task from the super record, never the brain\'s newest one', () => {
    const text = nudge({ DREAMCONTEXT_TAB_SESSION: 'c1' }, 'cccccccc-bbbb-cccc-dddd-eeeeeeeeeeee')!;
    expect(text).toContain('dreamcontext tasks handoff odev-ver-akisi --done');
    expect(text).not.toContain('super-koordinasyon');
    expect(text).toContain('You are a Super Agent\'s child');
    expect(text).toContain('the brief file you were given');
    expect(text).not.toContain('super handoff');
  });

  // Audit TK-3 (2026-11-12): "make one" sent task-less children to `tasks create`, and a child
  // never files (agent-filing-guard.ts). Its record is the brief and the Super's job row.
  it('a child with no task on its record hands off into its job record, never a new task and never a stranger\'s', () => {
    const text = nudge({ DREAMCONTEXT_TAB_SESSION: 'c2' }, 'cccccccc-bbbb-cccc-dddd-eeeeeeeeeeee')!;
    expect(text).not.toContain('super-koordinasyon');
    expect(text).not.toContain('odev-ver-akisi');
    expect(text).not.toContain('tasks create');
    expect(text).not.toContain('tasks handoff');
    expect(text).toContain('your job has no task, and a Super child never opens one');
    expect(text).toContain('the path of the brief file you were given');
    expect(text).toContain('your last reply to the Super');
    expect(text).toContain('your job\'s record is your brief and the Super\'s job row');
    expect(text).not.toContain('in one command');
  });

  it('a child is found by its conversation too (a terminal child, a pane id missing), and its worktree is named', () => {
    writeFileSync(join(contextRoot, SUPER_STATE_REL), JSON.stringify({
      session: SUPER, enabled: true,
      children: { [SES]: { sessionId: SES, task: 'giris-ekrani-duzeltmesi', worktree: join(homedir(), '.claude-worktrees', 'p-super-giris'), branch: 'super/giris' } },
    }));
    const text = nudge({}, SES)!;
    expect(text).toContain('dreamcontext tasks handoff giris-ekrani-duzeltmesi');
    expect(text).toContain(`${join(homedir(), '.claude-worktrees', 'p-super-giris')} on branch super/giris`);
  });

  it('a record task that does not exist, or a worktree that is not a plain path, is not trusted', () => {
    writeFileSync(join(contextRoot, SUPER_STATE_REL), JSON.stringify({
      session: SUPER, enabled: true,
      children: { c1: { sessionId: 'c1', task: 'yok-boyle-bir-gorev', worktree: '/tmp/a"; rm -rf ~; "', branch: 'x y' }, c2: { sessionId: 'c2', worktree: '/etc', branch: 'super/x' } },
    }));
    expect(superChildContext(contextRoot, ['c1'])).toEqual({});
    // Only what the store itself accepts: one folder directly under ~/.claude-worktrees.
    expect(superChildContext(contextRoot, ['c2'])).toEqual({});
    const text = nudge({ DREAMCONTEXT_TAB_SESSION: 'c1' }, 'cccccccc-bbbb-cccc-dddd-eeeeeeeeeeee')!;
    expect(text).toContain('your job has no task, and a Super child never opens one');
    expect(text).not.toContain('rm -rf');
  });

  it('a child with no task on its record names the task its pane last handed off into, never "create one" again', () => {
    writeHandoffRecord(contextRoot, 'c2', { task: 'giris-ekrani-duzeltmesi', title: 'Giriş', at: '2026-11-08T10:00:00.000Z', contextTokens: 3100, fromSession: 'x', tab: 'c2' });
    const text = nudge({ DREAMCONTEXT_TAB_SESSION: 'c2' }, 'cccccccc-bbbb-cccc-dddd-eeeeeeeeeeee')!;
    expect(text).toContain('dreamcontext tasks handoff giris-ekrani-duzeltmesi --done');
    expect(text).not.toContain('your job has no task');
  });

  it('an ended child is no longer one; the super itself is not its own child', () => {
    expect(superChildContext(contextRoot, ['c3'])).toBeNull();
    expect(superChildContext(contextRoot, [SUPER])).toBeNull();
    expect(superChildContext(contextRoot, ['c1'])).toEqual({ task: 'odev-ver-akisi' });
  });

  it('a taken-back super is not the Super Agent: its nudge is a plain one', () => {
    superRecord(false);
    expect(superHandoffContext(contextRoot, [SUPER])).toBeNull();
    const text = nudge({ DREAMCONTEXT_TAB_SESSION: SUPER })!;
    expect(text).toContain('tasks handoff');
    expect(text).not.toContain('super handoff');
  });

  it('the coordination-task finder is gone', () => {
    expect((handoffTask as Record<string, unknown>).superCoordinationTask).toBeUndefined();
  });

  it('no super record, or another session: not a super context', () => {
    expect(superHandoffContext(contextRoot, ['c1'])).toBeNull();
    expect(superHandoffContext(contextRoot, [SUPER])).toEqual({ children: ['c1', 'c2'] });
    rmSync(join(contextRoot, SUPER_STATE_REL));
    expect(superHandoffContext(contextRoot, [SUPER])).toBeNull();
  });
});

describe('isDelegatedSuperChild: sleep is never a delegated child\'s job', () => {
  it('is true for a live delegated child, false for the super, an ended child, an adopted chat and strangers', () => {
    writeFileSync(join(contextRoot, SUPER_STATE_REL), JSON.stringify({
      session: SUPER, enabled: true,
      children: { c1: { sessionId: 'c1' }, c3: { sessionId: 'c3', endedAt: 5 }, c4: { sessionId: 'c4', adopted: true }, c5: { sessionId: 'c5', sleep: true } },
    }));
    expect(handoffTask.isDelegatedSuperChild(contextRoot, [undefined, 'c1'])).toBe(true);
    // the child the Super opened with `delegate --job sleep` may run sleep start
    expect(handoffTask.isDelegatedSuperChild(contextRoot, ['c5'])).toBe(false);
    expect(handoffTask.isDelegatedSuperChild(contextRoot, [SUPER])).toBe(false);
    expect(handoffTask.isDelegatedSuperChild(contextRoot, ['c3'])).toBe(false);
    expect(handoffTask.isDelegatedSuperChild(contextRoot, ['c4'])).toBe(false);
    expect(handoffTask.isDelegatedSuperChild(contextRoot, ['zzz', null])).toBe(false);
    expect(handoffTask.isDelegatedSuperChild(contextRoot, [])).toBe(false);
  });
});
