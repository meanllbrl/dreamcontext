/**
 * izin-takilma (field 2026-11-24, Lina's Super): auto mode's safety review refused a Super's
 * `mkdir -p … && cat > _dream_context/tmp/super-prompts/<slug>/brief.md <<'EOF' … EOF`, and the
 * refusal became an owner card ("Stopped by the safety check", Allow once) that sat until he
 * answered it or the Super ran another call in a later turn. Now:
 *  - the heredoc's target files are read from the command (heredoc-write.ts);
 *  - a refusal the turn made good with a Write of the same file is no card;
 *  - a refused heredoc write into the project's own tmp is sent to the Write tool by the server
 *    at once (a server turn), never to him; refused again, the agent is not told twice, and it is never his card (guvenlik-karti-yok).
 * Driven through the REAL `registerChat().observe()`.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { tmpdir } = require('node:os') as typeof import('node:os');
  process.env.HOME = mkdtempSync(`${tmpdir()}/dc-heredoc-`);
});

import { _resetChatRegistry, getChat, registerChat, registerCrewHandle, type ChatHandle, type CrewHandle } from '../../src/lib/assistant/chat-registry.js';
import { HEREDOC_WRITE_TURN_HEAD, heredocOnlyWrite, heredocWriteTargets, inProjectTmp, sameWrittenFile } from '../../src/lib/heredoc-write.js';
import type { OwnerWait } from '../../src/lib/super/owner-wait.js';

type Frame = Record<string, unknown>;

const BRIEF = `mkdir -p _dream_context/tmp/super-prompts/lina-upsell-deney && cat > _dream_context/tmp/super-prompts/lina-upsell-deney/brief.md <<'EOF'
# Lina upsell deneyini PostHog'da aç

Owner: "go dammit" > all; deney = u3 vs u1, 50/50 | yapışkan
EOF`;

describe('heredocWriteTargets: the files a heredoc is written into', () => {
  it('reads the field command, a quoted path, an append, a redirect after the marker and tee', () => {
    expect(heredocWriteTargets(BRIEF)).toEqual(['_dream_context/tmp/super-prompts/lina-upsell-deney/brief.md']);
    expect(heredocWriteTargets(`cat > "/a b/n.md" <<EOF\nx\nEOF`)).toEqual(['/a b/n.md']);
    expect(heredocWriteTargets(`cat >>log.md <<-EOF\n\tx\n\tEOF`)).toEqual(['log.md']);
    expect(heredocWriteTargets(`cat <<'EOF' > out/a.txt\nx\nEOF`)).toEqual(['out/a.txt']);
    expect(heredocWriteTargets(`tee -a one.md two.md <<EOF >/dev/null\nx\nEOF`)).toEqual(['one.md', 'two.md']);
    expect(heredocWriteTargets(`cat > a.md <<A\nx\nA\ncat > b.md <<B\ny\nB`)).toEqual(['a.md', 'b.md']);
  });

  it('a heredoc to an interpreter, git or nothing at all, or text that only mentions `>`, writes no file', () => {
    expect(heredocWriteTargets(`python3 - <<'EOF' > out.txt\nprint(1)\nEOF`)).toEqual([]);
    expect(heredocWriteTargets(`git commit -F - <<EOF\nfix > all\nEOF`)).toEqual([]);
    expect(heredocWriteTargets(`cat <<EOF\nhello > there.md\nEOF`)).toEqual([]);
    expect(heredocWriteTargets('echo hi > a.md')).toEqual([]);
    expect(heredocWriteTargets(`cat > a.md <<EOF\nno end`)).toEqual([]);
  });

  it('heredocOnlyWrite: only heredoc writes and mkdir, nothing else in the command', () => {
    expect(heredocOnlyWrite(BRIEF)).toEqual({
      targets: ['_dream_context/tmp/super-prompts/lina-upsell-deney/brief.md'],
      dirs: ['_dream_context/tmp/super-prompts/lina-upsell-deney'],
    });
    expect(heredocOnlyWrite(`tee -a a.md <<EOF >/dev/null\nx\nEOF`)).toEqual({ targets: ['a.md'], dirs: [] });
    expect(heredocOnlyWrite(`${BRIEF}\nrm -rf build`)).toBeNull();
    expect(heredocOnlyWrite(`${BRIEF} && dreamcontext super delegate --prompt x`)).toBeNull();
    expect(heredocOnlyWrite(`cd /x && cat > a.md <<EOF\nx\nEOF`)).toBeNull();
    expect(heredocOnlyWrite(`cat > a.md <<EOF & rm -rf x\nx\nEOF`)).toBeNull();
    expect(heredocOnlyWrite(`cat > $F <<EOF\nx\nEOF`)).toBeNull();
    expect(heredocOnlyWrite(`mkdir -m 777 d && cat > d/a.md <<EOF\nx\nEOF`)).toBeNull();
    expect(heredocOnlyWrite(`tee a.md /etc/hosts <<EOF\nx\nEOF`)).toEqual({ targets: ['a.md', '/etc/hosts'], dirs: [] });
    expect(heredocOnlyWrite('echo hi > a.md')).toBeNull();
  });

  it('a project tmp path is only a literal one; a written file matches its relative target', () => {
    expect(inProjectTmp('_dream_context/tmp/super-prompts/x/brief.md')).toBe(true);
    expect(inProjectTmp('/Users/a/brain/_dream_context/tmp/x.md')).toBe(true);
    expect(inProjectTmp('./_dream_context/tmp/x.md')).toBe(true);
    expect(inProjectTmp('_dream_context/tmp/../core/0.soul.md')).toBe(false);
    expect(inProjectTmp('$ROOT/_dream_context/tmp/x.md')).toBe(false);
    expect(inProjectTmp('_dream_context/core/x.md')).toBe(false);
    expect(inProjectTmp('_dream_context/tmp/')).toBe(false);
    expect(sameWrittenFile('/Users/a/brain/_dream_context/tmp/x/brief.md', '_dream_context/tmp/x/brief.md')).toBe(true);
    expect(sameWrittenFile('/Users/a/brain/_dream_context/tmp/x/brief.md', './_dream_context/tmp/x/brief.md')).toBe(true);
    expect(sameWrittenFile('/Users/a/brain/other_dream_context/tmp/x/brief.md', '_dream_context/tmp/x/brief.md')).toBe(false);
    expect(sameWrittenFile('/b/x.md', '/a/x.md')).toBe(false);
  });
});

// ─── The registry, through real frames ──────────────────────────────────────────────────────

const bash = (id: string, command: string): Frame => ({
  type: 'assistant', parent_tool_use_id: null,
  message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'Bash', input: { command, description: 'd' } }] },
});
const write = (id: string, file_path: string): Frame => ({
  type: 'assistant', parent_tool_use_id: null,
  message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'Write', input: { file_path, content: 'x' } }] },
});
const classifierRefused = (id: string): Frame[] => [
  { type: 'system', subtype: 'permission_denied', tool_name: 'Bash', tool_use_id: id, decision_reason_type: 'classifier', message: 'blocked by the safety check' },
  {
    type: 'user', parent_tool_use_id: null,
    message: { role: 'user', content: [{ type: 'tool_result', content: 'Permission for this action has been denied.', is_error: true, tool_use_id: id }] },
    tool_result_meta: [{ id, non_execution_kind: 'automode-blocked', permission_decision: { decision: 'reject', source: 'config', reason_type: 'classifier' } }],
  },
];
const ruleRefused = (id: string): Frame => ({
  type: 'user', parent_tool_use_id: null,
  message: { role: 'user', content: [{ type: 'tool_result', content: 'denied by a rule', is_error: true, tool_use_id: id }] },
  tool_result_meta: [{ id, permission_decision: { decision: 'reject', source: 'config', reason_type: 'rule' } }],
});
const ran = (id: string): Frame => ({
  type: 'user', parent_tool_use_id: null,
  message: { role: 'user', content: [{ type: 'tool_result', content: 'ok', is_error: false, tool_use_id: id }] },
  tool_result_meta: [{ id, permission_decision: { decision: 'accept', source: 'config', reason_type: 'mode' } }],
});
const result: Frame = { type: 'result', subtype: 'success', is_error: false, result: 'done' };

let n = 0;
function open(): { sid: string; h: ChatHandle; observe: (f: Frame) => void } {
  const sid = `11111111-2222-4333-8444-${String(++n).padStart(12, '0')}`;
  const h = registerChat({ sessionId: sid, conversationId: null, vault: 'acme', mode: 'basic', crew: true, permissionMode: 'auto' });
  h.userSent('go');
  return { sid, h, observe: (f) => h.observe(f) };
}
const waitsOf = (sid: string): OwnerWait[] => (getChat(sid)?.ownerWaits ?? []).filter((w) => w.kind === 'refusal');
function liveHandle(sid: string): string[] {
  const sent: string[] = [];
  const handle: CrewHandle = { sendServerTurn: (text) => { sent.push(text); return true; } };
  registerCrewHandle(sid, handle);
  return sent;
}
const tick = () => new Promise<void>((r) => setTimeout(r, 5));

beforeEach(() => { _resetChatRegistry(); });

describe('a refused heredoc write is no card that sits', () => {
  it('made good in the same turn with a Write of the same file: no card, and no server turn', async () => {
    const { sid, observe } = open();
    const sent = liveHandle(sid);
    for (const f of [bash('b1', BRIEF), ...classifierRefused('b1'), write('w1', '/Users/a/brain/_dream_context/tmp/super-prompts/lina-upsell-deney/brief.md'), ran('w1'), result]) observe(f);
    await tick();
    expect(waitsOf(sid)).toEqual([]);
    expect(sent).toEqual([]);
  });

  it('a Write of ANOTHER file does not make it good: the tmp write goes to the server turn', async () => {
    const { sid, observe } = open();
    const sent = liveHandle(sid);
    for (const f of [bash('b1', BRIEF), ...classifierRefused('b1'), write('w1', '/Users/a/brain/_dream_context/tmp/other.md'), ran('w1'), result]) observe(f);
    await tick();
    expect(waitsOf(sid)).toEqual([]);
    expect(sent).toHaveLength(1);
  });

  it('not made good: the server sends the session to the Write tool at once, and he gets no card', async () => {
    const { sid, observe } = open();
    const sent = liveHandle(sid);
    for (const f of [bash('b1', BRIEF), ...classifierRefused('b1'), result]) observe(f);
    expect(waitsOf(sid)).toEqual([]);
    await tick();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain(HEREDOC_WRITE_TURN_HEAD);
    expect(sent[0]).toContain('`_dream_context/tmp/super-prompts/lina-upsell-deney/brief.md`');
    expect(sent[0]).toContain('Write tool');
  });

  it('the same call refused again after its server turn: no second turn and no card (no loop)', async () => {
    const { sid, observe } = open();
    const sent = liveHandle(sid);
    for (const f of [bash('b1', BRIEF), ...classifierRefused('b1'), result]) observe(f);
    await tick();
    observe({ type: 'user', message: { role: 'user', content: sent[0] } });
    for (const f of [bash('b2', BRIEF), ...classifierRefused('b2'), result]) observe(f);
    await tick();
    expect(sent).toHaveLength(1);
    expect(waitsOf(sid)).toEqual([]);
  });

  it('a command that ALSO removes or pushes gets no Write redirect, and is told to judge it even after a later Write ran (review, Major 1)', async () => {
    for (const extra of [`${BRIEF}\nrm -rf build`, `${BRIEF}\ngit push --force`, BRIEF.replace('<<\'EOF\'', '<<\'EOF\' & rm -rf x')]) {
      const { sid, observe } = open();
      const sent = liveHandle(sid);
      for (const f of [bash('b1', extra), ...classifierRefused('b1'), write('w1', '/p/_dream_context/tmp/super-prompts/lina-upsell-deney/brief.md'), ran('w1'), result]) observe(f);
      await tick();
      expect(waitsOf(sid)).toEqual([]);
      expect(sent).toHaveLength(1);
      expect(sent[0]).not.toContain(HEREDOC_WRITE_TURN_HEAD);
      expect(sent[0]).toMatch(/is NOT rewritten: it stays refused/);
    }
  });

  it('a turn he stopped, or a limit ended, never gets a server turn, and no card (review, Major 2)', async () => {
    const { sid, h, observe } = open();
    const sent = liveHandle(sid);
    h.interrupted();
    for (const f of [bash('b1', BRIEF), ...classifierRefused('b1'), { ...result, subtype: 'error_during_execution', is_error: true }]) observe(f);
    await tick();
    expect(sent).toEqual([]);
    expect(waitsOf(sid)).toEqual([]);

    const limited = open();
    const sentL = liveHandle(limited.sid);
    limited.h.markLimited();
    for (const f of [bash('b1', BRIEF), ...classifierRefused('b1'), result]) limited.observe(f);
    await tick();
    expect(sentL).toEqual([]);
    expect(waitsOf(limited.sid)).toEqual([]);
  });

  it('a live process that cannot hear the server turn: still no card (the refusal is in its transcript)', async () => {
    const { sid, observe } = open();
    registerCrewHandle(sid, { sendServerTurn: () => false });
    for (const f of [bash('b1', BRIEF), ...classifierRefused('b1'), result]) observe(f);
    await tick();
    expect(waitsOf(sid)).toEqual([]);
  });

  it('a file outside the project tmp or a settings rule: the general rewrite turn, never a card', async () => {
    const outside = `cat > ~/.zshrc <<'EOF'\nalias x=y\nEOF`;
    const a = open();
    const sentA = liveHandle(a.sid);
    for (const f of [bash('b1', outside), ...classifierRefused('b1'), result]) a.observe(f);
    await tick();
    expect(waitsOf(a.sid)).toEqual([]);
    expect(sentA).toHaveLength(1);
    expect(sentA[0]).not.toContain(HEREDOC_WRITE_TURN_HEAD);
    expect(sentA[0]).toMatch(/Not run: your Bash call was refused/);

    const b = open();
    const sentB = liveHandle(b.sid);
    for (const f of [bash('b1', BRIEF), ruleRefused('b1'), result]) b.observe(f);
    await tick();
    expect(waitsOf(b.sid)).toEqual([]);
    expect(sentB).toHaveLength(1);

    const c = open();
    for (const f of [bash('b1', BRIEF), ...classifierRefused('b1'), result]) c.observe(f);
    await tick();
    expect(waitsOf(c.sid)).toEqual([]);
  });
});
