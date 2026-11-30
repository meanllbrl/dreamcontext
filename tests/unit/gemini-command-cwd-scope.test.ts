/**
 * End review r1 (security), class gemini-command-cwd-escapes-scope, and its same-file Minors
 * (a path judged by its spelling, not by where it really is):
 *  - a command a `shell.allow` prefix admits runs only in the session's folders. Its `Cwd` / `cwd`,
 *    by its real path, must be the workspace or inside one of the policy's roots, in the bridge's
 *    answerer (`geminiBridgeVerdict`), the gate hook (`geminiPolicyVerdict`) and the headless
 *    read-only answerer (`readOnlyAllows`), through ONE rule (`runFolderInScope`);
 *  - `write.allow` matches where an edit really lands (a link under the output folder that points
 *    outside it admits nothing);
 *  - the answerer's read deny judges the spelled path and its real place (core `readDeniedPath`):
 *    a `~/.aws` linked elsewhere is still `~/.aws`;
 *  - a listing of a folder holding a credential file takes the tree check.
 * Fictional projects in a temp home; nothing runs a command.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { credentialReadDeny, type SurfacePolicy } from '../../src/lib/agent-runtime/contract.js';
import { callRunFoldersInScope, runFolderInScope, writeAllowForms } from '../../src/lib/agent-runtime/core/surface-policy.js';
import { geminiPolicyVerdict, type GeminiGateCall } from '../../src/lib/agent-runtime/adapters/gemini/gate.js';
import { geminiBridgeVerdict, type BridgeVerdictCtx } from '../../src/lib/t3-bridge/policy.js';
import { readOnlyAllows } from '../../src/lib/t3-bridge/run.js';

const symlinks = process.platform !== 'win32';
let root = '';
let home = '';
let ws = '';
let sibling = '';
const ENV = { PATH: '/usr/bin:/bin' } as NodeJS.ProcessEnv;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'dc-cwd-scope-')));
  home = join(root, 'home');
  ws = join(root, 'projects', 'lumen-notes');
  sibling = join(root, 'projects', 'other-notes');
  for (const d of [home, join(ws, 'out'), join(ws, '_dream_context'), join(sibling, '_dream_context')]) mkdirSync(d, { recursive: true });
});
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

/** A board-only card chat's shape (C7 row 11): its own board verbs, its output folder, nothing else. */
const cardPolicy = (unlisted: SurfacePolicy['unlisted'] = 'ask'): SurfacePolicy => ({
  surface: 'card-chat', run: 'interactive', read: 'anywhere', readDeny: null,
  write: { scope: 'none', allow: [join(ws, 'out', '**')] }, extraRoots: [],
  shell: { base: 'none', allow: ['dreamcontext whiteboard'] },
  network: false, mcp: false, subagents: false, denied: ['subagents'], unlisted,
});
const ctx = (): BridgeVerdictCtx => ({ cwd: ws, roots: [ws], env: ENV, places: [ws], home });
const COMMAND = 'dreamcontext whiteboard add lumen-board note';
const gateCall = (args: Record<string, unknown>, name = 'run_command'): GeminiGateCall => ({
  name, args, workspace: ws, cwd: typeof args.Cwd === 'string' ? args.Cwd : ws,
});
const gate = (args: Record<string, unknown>, policy = cardPolicy(), name = 'run_command') =>
  geminiPolicyVerdict(gateCall(args, name), { policy, env: ENV, home, places: [ws], linkedRoots: [] });

describe('runFolderInScope: the one rule', () => {
  it('the workspace, a folder inside it, no folder and a relative one inside are in scope', () => {
    mkdirSync(join(ws, 'notes'));
    for (const at of [undefined, null, '', ws, join(ws, 'notes'), 'notes', './notes']) expect(runFolderInScope(at, ws, [])).toBe(true);
  });
  it('a sibling project, a parent, a `..` climb and a non-string value are not', () => {
    for (const at of [sibling, join(root, 'projects'), '../other-notes', 42, {}]) expect(runFolderInScope(at, ws, [])).toBe(false);
  });
  it('a root the policy names is in scope', () => {
    expect(runFolderInScope(sibling, ws, [sibling])).toBe(true);
  });
  it.skipIf(!symlinks)('a folder inside the workspace that is a link pointing outside is judged where it points', () => {
    symlinkSync(sibling, join(ws, 'escape'));
    expect(runFolderInScope(join(ws, 'escape'), ws, [])).toBe(false);
    expect(runFolderInScope('escape', ws, [])).toBe(false);
  });
});

describe('a prefix-admitted command whose Cwd is another project is not admitted', () => {
  it('the bridge answerer: a sibling Cwd falls to unlisted; the workspace or no Cwd is allowed', () => {
    expect(geminiBridgeVerdict(cardPolicy(), 'Bash', { command: COMMAND, cwd: sibling }, ctx()).kind).toBe('unlisted');
    expect(geminiBridgeVerdict(cardPolicy(), 'Bash', { command: COMMAND, Cwd: sibling }, ctx()).kind).toBe('unlisted');
    expect(geminiBridgeVerdict(cardPolicy(), 'Bash', { command: COMMAND, cwd: ws }, ctx()).kind).toBe('allow');
    expect(geminiBridgeVerdict(cardPolicy(), 'Bash', { command: COMMAND }, ctx()).kind).toBe('allow');
  });

  it('the gate hook: a sibling Cwd follows unlisted (the card, or the refusal); the workspace or no Cwd is admitted', () => {
    expect(gate({ CommandLine: COMMAND, Cwd: sibling })).toEqual({ kind: 'defer' });
    expect(gate({ CommandLine: COMMAND, Cwd: sibling }, cardPolicy('deny')).kind).toBe('deny');
    expect(gate({ CommandLine: COMMAND, Cwd: ws })).toEqual({ kind: 'admit' });
    expect(gate({ CommandLine: COMMAND })).toEqual({ kind: 'admit' });
  });

  it.skipIf(!symlinks)('a Cwd that is a link inside the workspace pointing outside is not admitted in either layer', () => {
    const link = join(ws, 'escape');
    symlinkSync(sibling, link);
    expect(geminiBridgeVerdict(cardPolicy(), 'Bash', { command: COMMAND, cwd: link }, ctx()).kind).toBe('unlisted');
    expect(gate({ CommandLine: COMMAND, Cwd: link })).toEqual({ kind: 'defer' });
  });

  it('the headless read-only answerer applies the same rule to its prefix rule', () => {
    const policy: SurfacePolicy = { ...cardPolicy('deny'), run: 'headless' };
    const scope = { tool: 'antigravity' as const, policy, env: ENV, places: [ws], cwd: ws };
    expect(readOnlyAllows('Bash', { command: COMMAND }, scope)).toBe(true);
    expect(readOnlyAllows('Bash', { command: COMMAND, cwd: ws }, scope)).toBe(true);
    expect(readOnlyAllows('Bash', { command: COMMAND, cwd: sibling }, scope)).toBe(false);
  });

  it('every run-folder field the call carries is judged: a harmless cwd never covers a Cwd naming another project', () => {
    expect(callRunFoldersInScope({ cwd: ws, Cwd: sibling }, ws, [])).toBe(false);
    expect(callRunFoldersInScope({ cwd: '', Cwd: sibling }, ws, [])).toBe(false);
    expect(callRunFoldersInScope({ Cwd: ws, cwd: sibling }, ws, [])).toBe(false);
    expect(callRunFoldersInScope({ cwd: ws, Cwd: 7 }, ws, [])).toBe(false);
    expect(callRunFoldersInScope({ cwd: ws, Cwd: ws }, ws, [])).toBe(true);
    expect(callRunFoldersInScope({}, ws, [])).toBe(true);
    expect(geminiBridgeVerdict(cardPolicy(), 'Bash', { command: COMMAND, cwd: ws, Cwd: sibling }, ctx()).kind).toBe('unlisted');
    expect(gate({ CommandLine: COMMAND, Cwd: sibling, cwd: ws })).toEqual({ kind: 'defer' });
    expect(gate({ CommandLine: COMMAND, Cwd: ws, cwd: sibling })).toEqual({ kind: 'defer' });
    const scope = { tool: 'antigravity' as const, policy: { ...cardPolicy('deny'), run: 'headless' as const }, env: ENV, places: [ws], cwd: ws };
    expect(readOnlyAllows('Bash', { command: COMMAND, cwd: ws, Cwd: sibling }, scope)).toBe(false);
  });

  it('a command no prefix admits is unchanged: still unlisted wherever it runs', () => {
    expect(geminiBridgeVerdict(cardPolicy(), 'Bash', { command: 'npm --version', cwd: ws }, ctx()).kind).toBe('unlisted');
    expect(gate({ CommandLine: 'npm --version', Cwd: ws })).toEqual({ kind: 'defer' });
  });
});

describe.skipIf(!symlinks)('a path is judged where it really is', () => {
  it('write.allow: a link under the output folder that points outside admits no write, in either layer', () => {
    symlinkSync(sibling, join(ws, 'out', 'escape'));
    const outside = join(ws, 'out', 'escape', 'board.md');
    const inside = join(ws, 'out', 'board.md');
    expect(geminiBridgeVerdict(cardPolicy(), 'Write', { file_path: outside, content: 'x' }, ctx()).kind).toBe('unlisted');
    expect(geminiBridgeVerdict(cardPolicy(), 'Write', { file_path: inside, content: 'x' }, ctx()).kind).toBe('allow');
    expect(gate({ TargetFile: outside, CodeContent: 'x' }, cardPolicy(), 'create_file')).toEqual({ kind: 'defer' });
    expect(gate({ TargetFile: inside, CodeContent: 'x' }, cardPolicy(), 'create_file')).toEqual({ kind: 'admit' });
  });

  it('write.allow: an allowed folder spelled through a link (as /tmp is on macOS) still admits a write inside it', () => {
    const alias = join(root, 'alias-out');
    symlinkSync(join(ws, 'out'), alias);
    const policy: SurfacePolicy = { ...cardPolicy(), write: { scope: 'none', allow: [join(alias, '**')] } };
    const target = join(alias, 'board.md');
    expect(writeAllowForms(join(alias, '**'))).toEqual([join(alias, '**'), join(ws, 'out', '**')]);
    expect(geminiBridgeVerdict(policy, 'Write', { file_path: target, content: 'x' }, ctx()).kind).toBe('allow');
    expect(gate({ TargetFile: target, CodeContent: 'x' }, policy, 'create_file')).toEqual({ kind: 'admit' });
  });

  it('the answerer\'s read deny: ~/.aws linked into a dotfiles folder still refuses ~/.aws/credentials', () => {
    const dotfiles = join(home, 'dotfiles', 'aws');
    mkdirSync(dotfiles, { recursive: true });
    writeFileSync(join(dotfiles, 'credentials'), 'fictional\n');
    symlinkSync(dotfiles, join(home, '.aws'));
    const policy: SurfacePolicy = { ...cardPolicy(), readDeny: credentialReadDeny(home) };
    expect(geminiBridgeVerdict(policy, 'Read', { file_path: join(home, '.aws', 'credentials') }, ctx()).kind).toBe('refuse');
    // Its real place (`~/dotfiles/aws/credentials`) is in no denied folder by name; the spelled
    // `~/.aws/...` is, and that is enough. A plain project file still reads.
    expect(geminiBridgeVerdict(policy, 'Read', { file_path: join(ws, 'README.md') }, ctx()).kind).toBe('allow');
  });
});

describe('a listing takes the tree check', () => {
  it('LS of a folder holding a credential file is refused on a run with read denies; a clean folder is not', () => {
    writeFileSync(join(ws, 'out', 'board.md'), 'x\n');
    mkdirSync(join(ws, 'secrets'));
    writeFileSync(join(ws, 'secrets', '.env'), 'DEMO_TOKEN=fictional\n');
    const policy: SurfacePolicy = { ...cardPolicy('deny'), run: 'headless', readDeny: credentialReadDeny(home) };
    const scope = { tool: 'antigravity' as const, policy, env: ENV, places: [ws], cwd: ws };
    expect(readOnlyAllows('LS', { path: join(ws, 'secrets') }, scope)).toBe(false);
    expect(readOnlyAllows('LS', { path: join(ws, 'out') }, scope)).toBe(true);
  });
});
