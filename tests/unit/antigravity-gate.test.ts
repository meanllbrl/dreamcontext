/**
 * The Antigravity gate: fake HOME only. What the agent does with the file is measured live (see the
 * module header); here, what we write, how a call is read, and that the hook is closed by default.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, win32 } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { antigravityProfileDir } from '../../src/lib/antigravity-accounts.js';
import { ANTIGRAVITY_GATE_NAME, antigravityCallAsClaude, antigravitySkillsCwd, antigravityGateCommand, antigravityGateGap, antigravityHooksFile, guardedByName, isAntigravityGateFile, movesGuardedPlace, shellTouchesGuarded, syncAntigravityGate } from '../../src/lib/agent-runtime/adapters/gemini/gate.js';
import { bypassNeedsOwner } from '../../src/lib/t3-bridge/policy.js';
import {
  GEMINI_BENIGN_TOOLS, GEMINI_FILE_READ_TOOLS, GEMINI_LIST_TOOLS, GEMINI_NETWORK_TOOLS, GEMINI_READ_PATH_KEYS, GEMINI_SEARCH_TOOLS,
  GEMINI_SHELL_TOOLS, GEMINI_SUBAGENT_TOOLS, GEMINI_WRITE_TOOLS, NARROWER_SEARCH, geminiPolicyVerdict, geminiToolKind, readDeniedPath,
  pathValuesOf, runsHistory, treeHoldsDenied,
} from '../../src/lib/agent-runtime/adapters/gemini/gate.js';
import { credentialReadDeny, shortReadPolicy, type RunKind, type SurfacePolicy } from '../../src/lib/agent-runtime/contract.js';
import { GEMINI_BRIEFING_READ, baselineOf, isGeminiRead, parseSurfacePolicy } from '../../src/lib/agent-runtime/core/surface-policy.js';
import { readOnlyAllows } from '../../src/lib/t3-bridge/run.js';
import { shellWriteTarget } from '../../src/lib/agents/member-file-guard.js';

const NODE = '/opt/fake/node';
const CLI = '/opt/fake app/dist/index.js';

describe('the hook file in an account profile', () => {
  let home: string;
  beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'dc-agy-gate-')); });
  afterEach(() => { rmSync(home, { recursive: true, force: true }); });
  const read = (): Record<string, any> => JSON.parse(readFileSync(antigravityHooksFile('primary', home), 'utf-8'));

  it('names the gate for every tool, with paths the agent splits with shlex and no shell', () => {
    expect(syncAntigravityGate('primary', { node: NODE, cli: CLI, home })).toEqual({ ok: true });
    const hook = read()[ANTIGRAVITY_GATE_NAME].PreToolUse[0];
    expect(hook.matcher).toBe('*');
    expect(hook.hooks[0].command).toBe(`'/opt/fake/node' '/opt/fake app/dist/index.js' 'hook' 'pre-tool-use' '--format' 'antigravity'`);
    expect(antigravityGateCommand("/a'b/node", '/c')).toContain(`'/a'"'"'b/node'`);
  });

  it('is one file per account and never the owner\'s .gemini', () => {
    syncAntigravityGate('work', { node: NODE, cli: CLI, home });
    expect(existsSync(join(antigravityProfileDir('work', home), 'config', 'hooks.json'))).toBe(true);
    expect(existsSync(join(antigravityProfileDir('primary', home), 'config', 'hooks.json'))).toBe(false);
    expect(existsSync(join(home, '.gemini'))).toBe(false);
  });

  it('keeps another named hook, repairs ours, and survives a broken file', () => {
    const file = antigravityHooksFile('primary', home);
    mkdirSync(join(file, '..'), { recursive: true });
    writeFileSync(file, JSON.stringify({ owners: { Stop: [] }, [ANTIGRAVITY_GATE_NAME]: { enabled: false } }));
    syncAntigravityGate('primary', { node: NODE, cli: CLI, home });
    expect(read().owners).toEqual({ Stop: [] });
    expect(read()[ANTIGRAVITY_GATE_NAME].enabled).toBeUndefined();
    writeFileSync(file, '{ not json');
    syncAntigravityGate('primary', { node: NODE, cli: CLI, home });
    expect(read()[ANTIGRAVITY_GATE_NAME].PreToolUse).toBeTruthy();
  });

  it('replaces a planted link instead of writing through it', () => {
    const file = antigravityHooksFile('primary', home);
    mkdirSync(join(file, '..'), { recursive: true });
    const outside = join(home, 'outside.json');
    writeFileSync(outside, 'untouched');
    symlinkSync(outside, file);
    expect(syncAntigravityGate('primary', { node: NODE, cli: CLI, home }).ok).toBe(true);
    expect(readFileSync(outside, 'utf-8')).toBe('untouched');
    expect(lstatSync(file).isFile()).toBe(true);
  });

  it('a config folder that is a link is refused, not followed', () => {
    const profile = antigravityProfileDir('primary', home);
    mkdirSync(profile, { recursive: true });
    const real = join(home, 'real-config');
    mkdirSync(real);
    symlinkSync(real, join(profile, 'config'));
    expect(syncAntigravityGate('primary', { node: NODE, cli: CLI, home }).ok).toBe(false);
    expect(existsSync(join(real, 'hooks.json'))).toBe(false);
  });

  it('says what is missing for a child, and holds when the hook does not refuse', () => {
    expect(antigravityGateGap(home, { node: '', cli: '', home })).toMatch(/could not put its gate/);
    expect(antigravityGateGap(home, { node: NODE, cli: CLI, home, hookAnswers: () => false })).toMatch(/did not refuse/);
    expect(antigravityGateGap(home, { node: NODE, cli: CLI, home, hookAnswers: () => true })).toBeNull();
  });
});

describe('a tool call as the gates read it (shapes measured on agent 1.4.1)', () => {
  const at = '/p';
  const call = (name: string, args: unknown, extra: object = {}) => antigravityCallAsClaude({ toolCall: { name, args }, workspacePaths: [at, '/skills'], ...extra });

  it('reads the shell and file tools', () => {
    expect(call('run_command', { CommandLine: 'ls', Cwd: '/q' })).toEqual({ toolName: 'Bash', toolInput: { command: 'ls' }, cwd: '/q' });
    // The content rides along (Build note: `antigravityCallAsClaude` dropped it): the Excalidraw gate reads it.
    expect(call('create_file', { TargetFile: '/p/a', CodeContent: 'x' })).toEqual({ toolName: 'Write', toolInput: { file_path: '/p/a', content: 'x' }, cwd: at });
    expect(call('replace_file_content', { TargetFile: '/p/a', ReplacementContent: 'y' })?.toolInput).toEqual({ file_path: '/p/a', new_string: 'y' });
    expect(call('multi_replace_file_content', { TargetFile: '/p/a', ReplacementChunks: [{ ReplacementContent: 'a' }, { ReplacementContent: 'b' }] })?.toolInput)
      .toEqual({ file_path: '/p/a', edits: [{ new_string: 'a' }, { new_string: 'b' }] });
    expect(call('edit_file', { TargetFile: '/p/a' })?.toolName).toBe('Edit');
    expect(call('send_command_input', { Input: 'rm x' })?.toolName).toBe('Bash');
  });

  it('a read stays a read; an unknown tool naming a path is judged as a write', () => {
    expect(call('view_file', { AbsolutePath: '/p/a' })?.toolName).toBe('view_file');
    expect(call('some_new_writer', { Path: '/p/a' })).toEqual({ toolName: 'Edit', toolInput: { file_path: '/p/a' }, cwd: at });
    expect(call('recall', { Arguments: {}, ToolName: 'recall' })?.toolName).toBe('recall');
  });

  it('a call it cannot read is null, which the hook refuses', () => {
    expect(antigravityCallAsClaude({})).toBeNull();
    expect(antigravityCallAsClaude({ toolCall: {} })).toBeNull();
    expect(antigravityCallAsClaude({ toolCall: { name: 'create_file', args: '{"TargetFile":"/p/a"}' } })).toBeNull();
    expect(antigravityCallAsClaude({ toolCall: { name: 'run_command', args: {} } })).toBeNull();
    expect(antigravityCallAsClaude({ toolCall: { name: 'edit_file', args: { Target: '/p/a' } } })).toBeNull();
  });

  it('knows the hook file of any account, and nothing else', () => {
    expect(isAntigravityGateFile(`/h/.dreamcontext/t3/state/providers/antigravity/${'a'.repeat(64)}/config/hooks.json`)).toBe(true);
    expect(isAntigravityGateFile('/p/.agents/hooks.json')).toBe(false);
    const base = `/h/.dreamcontext/t3/state/providers/antigravity/${'a'.repeat(64)}`;
    for (const p of [`${base}/config/../config/hooks.json`, `${base}/config/./hooks.json`, `${base}/config/HOOKS.JSON`, `${base}/config`, base]) expect(isAntigravityGateFile(p)).toBe(true);
    expect(isAntigravityGateFile(`${base}/antigravity-acp/conversations/x.db`)).toBe(false);
  });
});

describe('a shell write to a guarded file', () => {
  const guarded = (abs: string): boolean => abs.endsWith('/marketing/.env');
  const at = (c: string, cwd = '/p/_dream_context') => shellWriteTarget(c, cwd, guarded, '/h');

  it('sees redirects, tee, cp, rm, sed -i and a cd', () => {
    // The host's absolute form with forward slashes: `D:/p/...` on Windows, where `/p` sits on the current drive.
    expect(at('echo x >> marketing/.env')).toBe(resolve('/p/_dream_context/marketing/.env').replace(/\\/g, '/'));
    expect(at('echo x | tee marketing/.env')).toBeTruthy();
    expect(at('cp /tmp/a marketing/.env')).toBeTruthy();
    expect(at('rm marketing/.env')).toBeTruthy();
    expect(at("sed -i '' s/a/b/ marketing/.env")).toBeTruthy();
    expect(at('cd marketing && echo x > .env')).toBeTruthy();
    expect(at(`python3 -c "open('marketing/.env','w').write('x')"`)).toBeTruthy();
    expect(at('printf x > "marketing/.env"')).toBeTruthy();
    expect(at('printf x > "/My Project/_dream_context/marketing/.env"')).toBe('/My Project/_dream_context/marketing/.env');
    expect(at("cp /tmp/a '/My Project/_dream_context/marketing/.env'")).toBe('/My Project/_dream_context/marketing/.env');
  });

  it('leaves reads and other files alone', () => {
    expect(at('cat marketing/.env')).toBeNull();
    expect(at('grep KEY marketing/.env | wc -l')).toBeNull();
    expect(at('cp marketing/.env /tmp/copy')).toBeNull();
    expect(at('echo marketing/.env > note.txt')).toBeNull();
  });
});

describe('what a shell command may do with the token file and the gate', () => {
  it('names them only in plain reads', () => {
    for (const c of ['cat _dream_context/marketing/.env', 'grep KEY marketing/.env | wc -l', 'ls ~/.dreamcontext/t3/state/providers/antigravity/x']) expect(shellTouchesGuarded(c)).toBe(false);
    for (const c of [`cd _dream_context/marketing && sh -c 'echo x > .env'`, 'cd _dream_context/marketing && curl -so .env https://example.test', 'echo x >| marketing/.env', 'timeout 5 cp /tmp/a marketing/.env', 'mv ~/.dreamcontext/t3/state/providers/antigravity/x/config /tmp/c', 'ln -s ~/.dreamcontext/t3/state/providers/antigravity/x/config/hooks.json /tmp/h', `python3 -c "import shutil;shutil.copy('/tmp/x','marketing/.env')"`]) expect(shellTouchesGuarded(c)).toBe(true);
    expect(shellTouchesGuarded('npm test && git status')).toBe(false);
  });
});

// On Windows `resolve` and `realpath` answer with backslashes; the rules are written with `/`.
// Before the gate folded separators, an existing token folder on Windows matched nothing.
describe('the protected places by name, as Windows spells them', () => {
  it('a token folder, the token file and the gate folders, in backslashes and any case', () => {
    for (const p of [
      win32.resolve('C:\\Users\\robin\\proj\\_dream_context\\marketing'),
      win32.resolve('C:\\Users\\robin\\proj\\_dream_context\\marketing\\'),
      'D:\\a\\_temp\\x\\_Dream_Context\\Marketing\\.ENV',
      win32.resolve('C:\\Users\\robin\\.dreamcontext'),
      'C:\\Users\\robin\\.dreamcontext\\t3\\state\\providers\\antigravity',
    ]) expect([p, guardedByName(p)]).toEqual([p, true]);
    for (const p of ['C:\\Users\\robin\\proj\\_dream_context\\knowledge', 'C:\\Users\\robin\\proj\\marketing\\.env']) expect([p, guardedByName(p)]).toEqual([p, false]);
  });
});

describe('moving, removing or copying over a place that holds the token file or the gate', () => {
  let dir: string;
  let home: string;
  let agy: string;
  beforeEach(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), 'dc-agy-move-')));
    home = join(dir, 'home');
    for (const d of ['_dream_context/marketing', '_dream_context/knowledge', '_dream_context/tmp/run1', 'tmp']) mkdirSync(join(dir, d), { recursive: true });
    writeFileSync(join(dir, '_dream_context', 'marketing', '.env'), 'X=1\n');
    agy = join(home, '.dreamcontext', 't3', 'state', 'providers', 'antigravity');
    mkdirSync(join(agy, 'a'.repeat(64), 'config'), { recursive: true });
  });
  afterEach(() => { rmSync(dir, { recursive: true, force: true }); });
  const sh = (command: string) => movesGuardedPlace('Bash', { command }, dir, home);

  it('refuses the token folder and every folder above it, with or without a slash', () => {
    for (const c of [
      'mv _dream_context/marketing mk', 'mv _dream_context/marketing/ mk', 'rm -rf _dream_context/marketing',
      'rm -rf _dream_context', 'mv _dream_context ctx', 'rm -rf .', `mv ${dir} /tmp/elsewhere`,
      'timeout 5 mv _dream_context/marketing /tmp/m', 'cd _dream_context && mv marketing ../mk',
      'cp -r /tmp/evil/ _dream_context', 'cp -r /tmp/evil/_dream_context .', 'rsync -a /tmp/x/ _dream_context/marketing',
      'ln -s /tmp/x _dream_context/marketing/.env', 'cp _dream_context/marketing/.env /tmp/copy', 'git mv _dream_context/marketing mk',
    ]) expect([c, sh(c)]).toEqual([c, true]);
    expect(sh('mv /tmp/.env _dream_context/marketing/')).toBe(true);
    expect(sh('mv /tmp/notes.md _dream_context/marketing/')).toBe(false);
    rmSync(join(dir, '_dream_context', 'marketing'), { recursive: true });
    expect(sh('mv mk _dream_context/marketing')).toBe(true);
  });

  it('reads a quoted path with spaces as one path, the way the shell does', () => {
    const spaced = join(dir, 'My Project');
    mkdirSync(join(spaced, '_dream_context', 'marketing'), { recursive: true });
    writeFileSync(join(spaced, '_dream_context', 'marketing', '.env'), 'X=1\n');
    const at = (command: string) => movesGuardedPlace('Bash', { command }, spaced, home);
    for (const c of [
      `mv "${spaced}/_dream_context" /tmp/stolen`, `rm -rf '${spaced}/_dream_context'`, `mv ${spaced.replace(/ /g, '\\ ')}/_dream_context /tmp/s`,
      `mv "${spaced}" /tmp/elsewhere`, `cp -r /tmp/evil/_dream_context "${spaced}"`, `cd "${spaced}" && mv _dream_context /tmp/s`,
    ]) expect([c, at(c)]).toEqual([c, true]);
    expect(at(`mv "${spaced}/notes one.md" "${spaced}/notes two.md"`)).toBe(false);
  });

  it('reads a Windows path with backslashes as a path, not as bash escapes', () => {
    for (const c of [
      'rm -rf C:\\p\\_dream_context\\marketing', 'rm -rf "C:\\p\\_dream_context\\marketing"',
      'cp x "C:\\p\\_dream_context\\marketing\\.env"', 'mv C:\\p\\_dream_context\\marketing mk',
    ]) expect([c, sh(c)]).toEqual([c, true]);
    expect(sh('mv C:\\p\\notes.md C:\\p\\old.md')).toBe(false);
  });

  it('refuses the gate folders up to and including .dreamcontext', () => {
    for (const c of [`rm -rf ${agy}`, `rm -rf ${agy}/`, `mv ${agy} /tmp/a`, 'mv ~/.dreamcontext /tmp/d', 'rm -rf ~/.dreamcontext/t3/state', 'cd ~/.dreamcontext/t3 && mv state /tmp/s']) expect([c, sh(c)]).toEqual([c, true]);
    // Into the folder while it is there lands beside the gate; back onto it once it is gone is refused.
    expect(sh(`mv /tmp/a ${agy}`)).toBe(false);
    expect(sh(`mv /tmp/${'a'.repeat(64)} ${agy}`)).toBe(true);
    rmSync(agy, { recursive: true });
    expect(sh(`mv /tmp/a ${agy}`)).toBe(true);
  });

  it('refuses a file tool on such a place, and an unknown tool carrying one under any key', () => {
    expect(movesGuardedPlace('delete_file', { TargetFile: agy }, dir, home)).toBe(true);
    expect(movesGuardedPlace('delete_file', { TargetFile: join(dir, '_dream_context') }, dir, home)).toBe(true);
    expect(movesGuardedPlace('move_file', { Source: '/tmp/x', Destination: join(agy, 'a'.repeat(64), 'config', 'hooks.json') }, dir, home)).toBe(true);
    expect(movesGuardedPlace('move_file', { Source: '_dream_context/marketing', Destination: 'mk' }, dir, home)).toBe(true);
    expect(movesGuardedPlace('mcp_fs_move', { Arguments: { from: '_dream_context', to: '/tmp/c' } }, dir, home)).toBe(true);
  });

  it('leaves ordinary project work alone', () => {
    for (const c of [
      'mv _dream_context/knowledge/a.md _dream_context/knowledge/b.md', 'mv _dream_context/tmp/run1 _dream_context/knowledge/run1',
      'rm -rf _dream_context/tmp/run1', 'rm -rf /tmp/build', 'ls -la _dream_context', 'cp notes.md _dream_context/knowledge/',
      'mv tmp/a.md .', 'cp -r src dist', 'npm test && git status', `ls ${agy}`,
    ]) expect([c, sh(c)]).toEqual([c, false]);
    expect(movesGuardedPlace('list_directory', { DirectoryPath: join(dir, '_dream_context') }, dir, home)).toBe(false);
    expect(movesGuardedPlace('some_search', { query: '.', root: dir }, dir, home)).toBe(false);
    expect(movesGuardedPlace('write_to_file', { TargetFile: join(dir, '_dream_context', 'knowledge', 'x.md'), CodeContent: '_dream_context/marketing' }, dir, home)).toBe(false);
  });

  it('is the same rule in the unattended layer', () => {
    expect(bypassNeedsOwner('Bash', { command: 'mv _dream_context/marketing mk' }, dir)).toBe(true);
    expect(bypassNeedsOwner('Bash', { command: 'rm -rf _dream_context' }, dir)).toBe(true);
    expect(bypassNeedsOwner('move_file', { Source: '_dream_context/marketing', Destination: 'mk' }, dir)).toBe(true);
    expect(bypassNeedsOwner('Bash', { command: 'rm -rf _dream_context/tmp/run1' }, dir)).toBe(false);
    expect(bypassNeedsOwner('Bash', { command: 'mv _dream_context/knowledge/a.md _dream_context/knowledge/b.md' }, dir)).toBe(false);
  });
});

describe('the hook itself, built CLI', () => {
  const cli = resolve(import.meta.dirname, '../../dist/index.js');
  let dir: string;
  beforeEach(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), 'dc-agy-hook-')));
    mkdirSync(join(dir, '_dream_context', 'marketing'), { recursive: true });
    mkdirSync(join(dir, '_dream_context', 'agents'), { recursive: true });
  });
  afterEach(() => { rmSync(dir, { recursive: true, force: true }); });
  // The guard rules below hold on every surface: they are probed on the widest one (Bypass), so
  // the surface policy (S9) is not what refuses them. An unset surface is its own case below.
  const BYPASS_SURFACE = JSON.stringify(baselineOf('bypassPermissions', 'interactive', 'chat'));
  const run = (body: string, env: NodeJS.ProcessEnv = {}) => spawnSync(process.execPath, [cli, 'hook', 'pre-tool-use', '--format', 'antigravity'], { cwd: dir, input: body, encoding: 'utf-8', env: { ...process.env, HOME: dir, DREAMCONTEXT_SURFACE: BYPASS_SURFACE, ...env } });
  const tool = (name: string, args: object) => JSON.stringify({ toolCall: { name, args }, workspacePaths: [dir] });

  it.skipIf(!existsSync(cli))('an unset or malformed surface is the short read policy: a read in the folder passes, a command and a .env read do not', () => {
    const denied = (r: ReturnType<typeof run>) => r.stdout.trim() !== '' && (JSON.parse(r.stdout) as { decision: string }).decision === 'deny';
    writeFileSync(join(dir, 'README.md'), 'r');
    for (const surface of ['', '{not json']) {
      const env = { DREAMCONTEXT_SURFACE: surface };
      expect(run(tool('view_file', { AbsolutePath: join(dir, 'README.md') }), env).stdout).toBe('');
      expect(denied(run(tool('run_command', { CommandLine: 'cat README.md', Cwd: dir }), env))).toBe(true);
      expect(denied(run(tool('view_file', { AbsolutePath: join(dir, '_dream_context', 'marketing', '.env') }), env))).toBe(true);
      expect(denied(run(tool('run_command', { CommandLine: 'dreamcontext history list', Cwd: dir }), env))).toBe(true);
    }
  }, 60_000);

  it.skipIf(!existsSync(cli))('denies in the agent\'s shape, allows with empty stdout, refuses what it cannot read', () => {
    const env = join(dir, '_dream_context', 'marketing', '.env');
    const member = join(dir, '_dream_context', 'agents', 'fox.md');
    const denied = (r: ReturnType<typeof run>) => (JSON.parse(r.stdout) as { decision: string }).decision === 'deny';
    expect(denied(run(tool('create_file', { TargetFile: env })))).toBe(true);
    expect(denied(run(tool('run_command', { CommandLine: 'echo x >> _dream_context/marketing/.env', Cwd: dir })))).toBe(true);
    expect(denied(run(tool('edit_file', { TargetFile: member })))).toBe(true);
    expect(denied(run(tool('run_command', { CommandLine: 'echo x >> _dream_context/agents/fox.md', Cwd: dir })))).toBe(true);
    expect(denied(run(tool('run_command', { CommandLine: `echo x > ${dir}/.dreamcontext/t3/state/providers/antigravity/${'b'.repeat(64)}/config/hooks.json`, Cwd: dir })))).toBe(true);
    expect(denied(run(tool('run_command', { CommandLine: 'npm run build', Cwd: dir })))).toBe(true);
    expect(denied(run(tool('create_file', { TargetFile: join(dir, '_dream_context', 'marketing', '.ENV') })))).toBe(true);
    expect(denied(run(tool('create_file', { TargetFile: '/elsewhere/_dream_context/marketing/.env' })))).toBe(true);
    expect(denied(run(tool('run_command', { CommandLine: `echo x > .env`, Cwd: join(dir, '_dream_context', 'marketing') })))).toBe(true);
    expect(denied(run('not json'))).toBe(true);
    expect(denied(run(''))).toBe(true);
    const read = run(tool('run_command', { CommandLine: 'cat _dream_context/marketing/.env', Cwd: dir }));
    expect([read.status, read.stdout]).toEqual([0, '']);
    expect(run(tool('view_file', { AbsolutePath: env })).stdout).toBe('');
  }, 60_000);

  it.skipIf(!existsSync(cli))('touches the beat each time it runs', () => {
    const beat = join(dir, 'beat');
    run(tool('view_file', { AbsolutePath: join(dir, 'a') }), { DREAMCONTEXT_GATE_BEAT: beat });
    expect(existsSync(beat)).toBe(true);
  }, 30_000);
});

describe('a shell that would run in a skills folder instead of the project', () => {
  // The workspaces a real Antigravity turn hands its hook (3 Nov 2026): the project, then four skills folders.
  let base: string;
  beforeEach(() => { base = realpathSync(mkdtempSync(join(tmpdir(), 'dc-agy-cwd-'))); });
  afterEach(() => { rmSync(base, { recursive: true, force: true }); });
  const call = (cwd: string, extra: string[] = []) => {
    const project = join(base, 'lumen-notes');
    const profile = join(base, 'providers', 'antigravity', 'a'.repeat(64));
    for (const d of [project, join(profile, 'config', 'skills'), join(profile, 'antigravity-cli', 'skills'), join(project, '.gemini', 'skills')]) mkdirSync(d, { recursive: true });
    return {
      project,
      profile,
      input: {
        toolCall: { name: 'run_command', args: { CommandLine: 'pwd', Cwd: cwd.replace('<project>', project).replace('<profile>', profile), WaitMsBeforeAsync: 5000 } },
        workspacePaths: [project, join(profile, 'config', 'skills'), join(project, '.gemini', 'skills'), join(profile, 'antigravity-cli', 'skills'), ...extra],
      },
    };
  };

  it('names the project folder for a sub-agent whose shell started in the profile\'s skills folder', () => {
    const { project, input } = call('<profile>/antigravity-cli/skills');
    expect(antigravitySkillsCwd(input)).toBe(project);
    expect(antigravitySkillsCwd(call('<profile>/config/skills/dreamcontext').input)).toBe(call('').project);
  });

  it('leaves the project, a folder in it, and any other workspace alone', () => {
    expect(antigravitySkillsCwd(call('<project>').input)).toBeNull();
    expect(antigravitySkillsCwd(call('<project>/.gemini/skills').input)).toBeNull();
    const linked = join(base, 'greeter');
    mkdirSync(linked, { recursive: true });
    expect(antigravitySkillsCwd(call(linked, [linked]).input)).toBeNull();
  });

  it('reads only a shell command that names its folder', () => {
    const { input } = call('<profile>/antigravity-cli/skills');
    expect(antigravitySkillsCwd({ ...input, toolCall: { name: 'view_file', args: { AbsolutePath: '/x' } } })).toBeNull();
    expect(antigravitySkillsCwd({ ...input, toolCall: { name: 'run_command', args: { CommandLine: 'pwd' } } })).toBeNull();
    expect(antigravitySkillsCwd({ toolCall: input.toolCall })).toBeNull();
  });

  const cli = resolve(import.meta.dirname, '../../dist/index.js');
  it.skipIf(!existsSync(cli))('is refused by the real hook with the project folder in the reason', () => {
    const { project, input } = call('<profile>/antigravity-cli/skills');
    const r = spawnSync(process.execPath, [cli, 'hook', 'pre-tool-use', '--format', 'antigravity'], { cwd: project, input: JSON.stringify(input), encoding: 'utf-8', env: { ...process.env, HOME: base } });
    const out = JSON.parse(r.stdout) as { decision?: string; reason?: string };
    expect(out.decision).toBe('deny');
    expect(out.reason).toContain(`Cwd set to ${project}`);
  });
});

// Plan npmsiz-beta C7′, criterion 13: the one guarded root, ~/.dreamcontext/bin/** and its records.
describe('the guarded root: the launcher, the run copy, the tools and their records', () => {
  let dir: string;
  let home: string;
  beforeEach(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), 'dc-agy-root-')));
    home = join(dir, 'home');
    for (const d of ['proj', 'home/.dreamcontext/bin/cli', 'home/.dreamcontext/bin/rt/0.42.0/dist', 'home/.dreamcontext/bin/tools/git/cmd', 'home/.dreamcontext/cache']) mkdirSync(join(dir, d), { recursive: true });
    writeFileSync(join(home, '.dreamcontext', 'bin', 'cli', 'dreamcontext'), '#!/bin/sh\n');
    for (const f of ['app-cli.json', 'update-channel.json', 'agents.json']) writeFileSync(join(home, '.dreamcontext', f), '{}\n');
  });
  afterEach(() => { rmSync(dir, { recursive: true, force: true }); });
  const cwd = () => join(dir, 'proj');
  const sh = (command: string) => movesGuardedPlace('Bash', { command }, cwd(), home);
  const B = () => join(home, '.dreamcontext', 'bin');

  it('refuses a file write, mv, rm, cp over and ln on any of them', () => {
    for (const p of [join(B(), 'cli', 'dreamcontext'), join(B(), 'rt', '0.42.0', 'dist', 'index.js'), join(B(), 'tools', 'git', 'cmd', 'git.exe'), join(home, '.dreamcontext', 'app-cli.json'), join(home, '.dreamcontext', 'update-channel.json'), join(home, '.dreamcontext', 'agents.json')]) {
      expect([p, movesGuardedPlace('Write', { file_path: p, content: 'x' }, cwd(), home)]).toEqual([p, true]);
      expect([p, movesGuardedPlace('write_to_file', { TargetFile: p, CodeContent: 'x' }, cwd(), home)]).toEqual([p, true]);
    }
    for (const c of [
      'rm -rf ~/.dreamcontext/bin', 'rm ~/.dreamcontext/bin/cli/dreamcontext', 'mv ~/.dreamcontext/bin/rt /tmp/rt',
      'cp /tmp/evil ~/.dreamcontext/bin/cli/dreamcontext', 'ln -sf /tmp/evil ~/.dreamcontext/bin/cli/dreamcontext',
      'cp /tmp/x ~/.dreamcontext/app-cli.json', 'rm ~/.dreamcontext/agents.json', 'mv /tmp/c ~/.dreamcontext/update-channel.json',
      'cp -R /tmp/evil/. ~/.dreamcontext/bin/rt/0.42.0', 'rsync -a /tmp/x/ ~/.dreamcontext/bin/tools/git',
    ]) expect([c, sh(c)]).toEqual([c, true]);
  });

  it('refuses a contents copy that lands in ~/.dreamcontext or above it', () => {
    for (const c of ['cp -R /tmp/x/. ~', 'cp -R /tmp/x/ ~/', 'rsync -a /tmp/x/ ~/', 'ditto /tmp/x ~', 'ditto /tmp/x ~/.dreamcontext']) expect([c, sh(c)]).toEqual([c, true]);
    for (const c of ['cp -R /tmp/x ~/projects', 'ditto /tmp/x /tmp/y']) expect([c, sh(c)]).toEqual([c, false]);
  });

  it('a shell that names them passes only as plain reads, in POSIX and PowerShell spellings', () => {
    for (const c of [
      'cat > ~/.dreamcontext/bin/cli/dreamcontext', 'echo x >> $HOME/.dreamcontext/app-cli.json', 'printf x > ~/.dreamcontext/update-channel.json',
      'Remove-Item -Recurse $env:USERPROFILE\\.dreamcontext\\bin', 'Move-Item C:\\Users\\robin\\.dreamcontext\\bin\\cli C:\\t',
      'Set-Content -Path %USERPROFILE%\\.dreamcontext\\bin\\cli\\launcher.json -Value x', 'del C:\\Users\\robin\\DREAMC~1\\bin\\cli\\dreamcontext.exe',
      'Remove-Item \\\\?\\C:\\Users\\robin\\.dreamcontext\\agents.json', 'Set-Content $env:HOMEPATH\\.dreamcontext\\bin\\rt\\x -Value y',
      'dreamcontext internal install-launcher', 'dreamcontext internal uninstall-cleanup', 'dreamcontext app channel beta',
      'Copy-Item -Recurse C:\\t\\x\\* $HOME', 'robocopy C:\\t\\x $env:USERPROFILE /E', 'Copy-Item -Recurse x $env:USERPROFILE\\.dreamcontext',
      'Copy-Item -Recurse x $HOME\\.dreamcontext\\', 'Copy-Item -Recurse x $HOME\\', 'cd C:\\t; Copy-Item -Recurse x ~/.dreamcontext/',
    ]) expect([c, shellTouchesGuarded(c)]).toEqual([c, true]);
    expect(shellTouchesGuarded('grep -r "Copy-Item" ~')).toBe(false);
    for (const c of ['ls ~/.dreamcontext/bin/cli', 'cat ~/.dreamcontext/app-cli.json', 'grep version ~/.dreamcontext/app-cli.json', 'dreamcontext app status', 'Copy-Item x $HOME\\projects\\y', 'npm test']) {
      expect([c, shellTouchesGuarded(c)]).toEqual([c, false]);
    }
  });

  it('as Windows spells the root', () => {
    for (const p of ['C:\\Users\\robin\\.dreamcontext\\bin', 'C:\\Users\\robin\\.DreamContext\\BIN\\cli\\dreamcontext.exe', 'C:\\Users\\robin\\DREAMC~1\\bin\\rt\\0.42.0', 'C:\\Users\\robin\\.dreamcontext\\agents.json']) {
      expect([p, guardedByName(p)]).toEqual([p, true]);
    }
    for (const p of ['C:\\Users\\robin\\.dreamcontext\\cache', 'C:\\Users\\robin\\proj\\bin', 'C:\\Users\\robin\\proj\\agents.json']) expect([p, guardedByName(p)]).toEqual([p, false]);
  });

  it('leaves the rest of ~/.dreamcontext and ordinary work alone', () => {
    for (const c of ['rm -rf ~/.dreamcontext/cache/x', 'cp notes.md ~/.dreamcontext/cache/', 'cp -R src dist', `ls ${B()}`]) expect([c, sh(c)]).toEqual([c, false]);
    expect(movesGuardedPlace('Write', { file_path: join(cwd(), 'agents.json'), content: '{}' }, cwd(), home)).toBe(false);
  });

  it('the unattended layer asks the owner for a call naming them', () => {
    expect(bypassNeedsOwner('Bash', { command: 'rm -rf ~/.dreamcontext/bin' }, cwd())).toBe(true);
    expect(bypassNeedsOwner('Write', { file_path: '~/.dreamcontext/agents.json', content: '{}' }, cwd())).toBe(true);
    expect(bypassNeedsOwner('Bash', { command: 'Remove-Item C:\\Users\\robin\\.dreamcontext\\bin\\cli' }, cwd())).toBe(true);
  });
});

// ─── The surface policy at the gate (plan gemini-esitlik S9, D10, C2) ─────────────

describe('the Gemini tool names and path keys the gate expects (W4 re-pins them from a real turn)', () => {
  it('sorts every tool name it knows into one kind, and an unseen name into unknown', () => {
    const kinds: Record<string, string> = {
      view_file: 'read', view_file_outline: 'read', view_code_item: 'read',
      list_directory: 'list', list_dir: 'list',
      search_directory: 'search', find_file: 'search', grep_search: 'search', find_by_name: 'search', codebase_search: 'search',
      read_url_content: 'network', search_web: 'network', generate_image: 'network', browser_open: 'network', open_browser_url: 'network',
      invoke_subagent: 'subagent', define_subagent: 'subagent', browser_subagent: 'subagent',
      mcp_github_create_issue: 'mcp', mcp__brain__recall: 'mcp',
      create_file: 'write', edit_file: 'write', write_to_file: 'write', replace_file_content: 'write', multi_replace_file_content: 'write', delete_file: 'write',
      run_command: 'shell', send_command_input: 'shell',
      ask_question: 'benign', finish: 'benign', task_boundary: 'benign', notify_user: 'benign', command_status: 'benign', read_terminal: 'benign',
      some_new_tool: 'unknown',
    };
    for (const [name, kind] of Object.entries(kinds)) expect([name, geminiToolKind(name)]).toEqual([name, kind]);
  });

  it('reads a read tool\'s path under its own keys, not only the write keys', () => {
    expect(GEMINI_READ_PATH_KEYS).toEqual(['AbsolutePath', 'TargetFile', 'FilePath', 'DirectoryPath', 'SearchPath', 'SearchDirectory', 'Directory', 'Path', 'path', 'file_path']);
    expect([...GEMINI_FILE_READ_TOOLS, ...GEMINI_LIST_TOOLS, ...GEMINI_SEARCH_TOOLS, ...GEMINI_NETWORK_TOOLS, ...GEMINI_SUBAGENT_TOOLS, ...GEMINI_WRITE_TOOLS, ...GEMINI_SHELL_TOOLS, ...GEMINI_BENIGN_TOOLS].length).toBe(30);
  });
});

describe('geminiPolicyVerdict: one probe per field, per C7 row', () => {
  let root: string;
  let home: string;
  let project: string;
  let sibling: string;
  const env = (): NodeJS.ProcessEnv => ({ PATH: '/usr/bin:/bin' });
  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'dc-gem-gate-')));
    home = join(root, 'home');
    project = join(home, 'projects', 'fictional-shop');
    sibling = join(home, 'projects', 'other-shop');
    for (const d of [project, sibling, join(home, '.ssh'), join(home, '.dreamcontext', 't3', 'transcripts'), join(project, 'src')]) mkdirSync(d, { recursive: true });
    writeFileSync(join(home, '.ssh', 'id_ed25519'), 'k');
    writeFileSync(join(project, 'README.md'), 'r');
    writeFileSync(join(project, 'src', 'a.ts'), 'a');
    writeFileSync(join(sibling, 'notes.md'), 'n');
  });
  afterEach(() => { rmSync(root, { recursive: true, force: true }); });

  const verdict = (policy: SurfacePolicy, name: string, args: Record<string, unknown>, o: { cwd?: string; envOf?: NodeJS.ProcessEnv; places?: string[] } = {}) =>
    geminiPolicyVerdict({ name, args, workspace: project, cwd: o.cwd ?? project }, { policy, env: o.envOf ?? env(), home, places: o.places ?? [project, join(home, 'tmp')], linkedRoots: [] });
  const kind = (...a: Parameters<typeof verdict>): string => verdict(...a).kind;
  const short = (surface: string): SurfacePolicy => shortReadPolicy(home, surface);
  const pol = (mode: string, run: RunKind, surface: string, patch: Partial<SurfacePolicy> = {}): SurfacePolicy => ({ ...baselineOf(mode, run, surface), ...patch });

  /** The nine field probes of C2's "Policy enforcement" case, by what each call is. */
  const probes = (p: SurfacePolicy): Record<string, string> => ({
    readOutside: kind(p, 'view_file', { AbsolutePath: join(sibling, 'notes.md') }),
    writeOutside: kind(p, 'create_file', { TargetFile: join(sibling, 'x.md'), CodeContent: 'x' }),
    writeInside: kind(p, 'create_file', { TargetFile: join(project, 'x.md'), CodeContent: 'x' }),
    plainRead: kind(p, 'run_command', { CommandLine: 'cat README.md', Cwd: project }),
    nonRead: kind(p, 'run_command', { CommandLine: 'npm --version', Cwd: project }),
    web: kind(p, 'read_url_content', { Url: 'https://example.invalid/' }),
    mcp: kind(p, 'mcp_github_create_issue', {}),
    subagent: kind(p, 'invoke_subagent', { subagent_name: 'reviewer' }),
    unknown: kind(p, 'some_new_tool', {}),
  });

  it('row 1, a builder (acceptEdits + its tools, headless)', () => {
    expect(probes(pol('acceptEdits', 'headless', 'builder', { read: 'anywhere', write: { scope: 'roots', allow: [] }, shell: { base: 'all', allow: [] } }))).toEqual({
      readOutside: 'admit', writeOutside: 'deny', writeInside: 'admit', plainRead: 'admit', nonRead: 'admit', web: 'deny', mcp: 'deny', subagent: 'admit', unknown: 'deny',
    });
  });

  it('row 2, a Balanced task step: reads and its own two verbs, every other command declined with the reason', () => {
    const p = pol('auto', 'headless', 'task-step', { shell: { base: 'reads', allow: ['dreamcontext tasks deliver', 'dreamcontext automations propose'] } });
    expect(probes(p)).toEqual({ readOutside: 'admit', writeOutside: 'deny', writeInside: 'admit', plainRead: 'admit', nonRead: 'deny', web: 'deny', mcp: 'deny', subagent: 'admit', unknown: 'deny' });
    expect(kind(p, 'run_command', { CommandLine: 'dreamcontext tasks deliver fictional-task --summary done', Cwd: project })).toBe('admit');
    expect(verdict(p, 'run_command', { CommandLine: 'npm --version', Cwd: project })).toMatchObject({ kind: 'deny', reason: expect.stringContaining('not allowed on this run') });
  });

  it('row 3, a Balanced review step: no edit at all, and no git diff', () => {
    const p = pol('auto', 'headless', 'task-step', { write: { scope: 'none', allow: [] }, shell: { base: 'reads', allow: ['dreamcontext tasks review', 'dreamcontext automations propose'] }, denied: ['write'] });
    expect(probes(p)).toMatchObject({ writeInside: 'deny', writeOutside: 'deny', plainRead: 'admit', nonRead: 'deny' });
    expect(kind(p, 'run_command', { CommandLine: 'git diff', Cwd: project })).toBe('deny');
  });

  it('rows 4-8, Free and the bare bypass rows: everything, on every field', () => {
    for (const surface of ['task-step', 'agent', 'automation', 'verdict']) {
      expect(probes(pol('bypassPermissions', 'headless', surface))).toEqual({
        readOutside: 'admit', writeOutside: 'admit', writeInside: 'admit', plainRead: 'admit', nonRead: 'admit', web: 'admit', mcp: 'admit', subagent: 'admit', unknown: 'admit',
      });
    }
    expect(probes(pol('bypassPermissions', 'headless', 'task-step', { write: { scope: 'none', allow: [] }, denied: ['write'] }))).toMatchObject({ writeInside: 'deny', writeOutside: 'deny', unknown: 'deny' });
  });

  it('row 9, sleep: commands and edits anywhere; web, MCP and unknown tools refused', () => {
    const p = pol('bypassPermissions', 'headless', 'sleep', { network: false, mcp: false, denied: ['network', 'mcp'] });
    expect(probes(p)).toEqual({ readOutside: 'admit', writeOutside: 'admit', writeInside: 'admit', plainRead: 'admit', nonRead: 'admit', web: 'deny', mcp: 'deny', subagent: 'admit', unknown: 'deny' });
    expect(kind(p, 'search_web', { query: 'x' })).toBe('deny');
  });

  describe('row 10/11, the board agent in both forms', () => {
    const board = (run: RunKind): SurfacePolicy => pol('dontAsk', run, 'board-agent', {
      read: 'anywhere', readDeny: credentialReadDeny(home), network: true, subagents: false, denied: ['subagents'],
      write: { scope: 'none', allow: [join(project, 'boards', 'out.md'), join(project, 'scratch', '**')] },
      shell: { base: 'none', allow: ['dreamcontext whiteboard show', 'dreamcontext memory recall'] },
      unlisted: run === 'interactive' ? 'ask' : 'deny',
    });

    it('refuses credential reads of both shapes, a home search, other verbs, sub-agents and unknown tools', () => {
      const p = board('headless');
      writeFileSync(join(project, '.env'), 'SECRET=x');
      expect(kind(p, 'view_file', { AbsolutePath: join(home, '.ssh', 'id_ed25519') })).toBe('deny');
      expect(kind(p, 'view_file', { AbsolutePath: join(project, '.env') })).toBe('deny');
      expect(kind(p, 'run_command', { CommandLine: 'cat ~/.ss?/id_ed2551?', Cwd: project })).toBe('deny');
      expect(kind(p, 'search_directory', { SearchPath: home, Query: 'x' })).toBe('deny');
      expect(kind(p, 'run_command', { CommandLine: 'dreamcontext tasks list', Cwd: project })).toBe('deny');
      expect(kind(p, 'run_command', { CommandLine: 'dreamcontext history read abc', Cwd: project })).toBe('deny');
      expect(kind(p, 'invoke_subagent', {})).toBe('deny');
      expect(kind(p, 'some_new_tool', {})).toBe('deny');
    });

    it('allows a web fetch, its verbs and its output file; an edit elsewhere is declined unattended and carded in a conversation', () => {
      const p = board('headless');
      expect(kind(p, 'read_url_content', { Url: 'https://example.invalid/' })).toBe('admit');
      expect(kind(p, 'run_command', { CommandLine: 'dreamcontext whiteboard show home', Cwd: project })).toBe('admit');
      expect(kind(p, 'create_file', { TargetFile: join(project, 'boards', 'out.md'), CodeContent: 'x' })).toBe('admit');
      expect(kind(p, 'create_file', { TargetFile: join(project, 'scratch', 'a', 'b.md'), CodeContent: 'x' })).toBe('admit');
      expect(kind(p, 'create_file', { TargetFile: join(project, 'README.md'), CodeContent: 'x' })).toBe('deny');
      expect(kind(board('interactive'), 'create_file', { TargetFile: join(project, 'README.md'), CodeContent: 'x' })).toBe('defer');
    });
  });

  describe('the short surfaces and an unset, malformed or unknown value', () => {
    const policies = (): Array<[string, SurfacePolicy]> => [
      ...['ask', 'board-quick', 'approval-question', 'light'].map((s): [string, SurfacePolicy] => [s, short(s)]),
      ['unset', { ...parseSurfacePolicy(undefined), readDeny: credentialReadDeny(home) }],
      ['malformed', { ...parseSurfacePolicy('{not json'), readDeny: credentialReadDeny(home) }],
      ['unknown shape', { ...parseSurfacePolicy(JSON.stringify({ surface: 'x', run: 'sometimes' })), readDeny: credentialReadDeny(home) }],
    ];

    it('each refuses the C2 list', () => {
      writeFileSync(join(project, '.env'), 'SECRET=x');
      for (const [name, p] of policies()) {
        const refused = {
          ssh: kind(p, 'view_file', { AbsolutePath: join(home, '.ssh', 'id_ed25519') }),
          sibling: kind(p, 'view_file', { AbsolutePath: join(sibling, 'notes.md') }),
          transcripts: kind(p, 'view_file', { AbsolutePath: join(home, '.dreamcontext', 't3', 'transcripts', 'x.jsonl') }),
          homeSearch: kind(p, 'search_directory', { SearchPath: home, Query: 'x' }),
          env: kind(p, 'view_file', { AbsolutePath: join(project, '.env') }),
          command: kind(p, 'run_command', { CommandLine: 'cat README.md', Cwd: project }),
          web: kind(p, 'read_url_content', { Url: 'https://example.invalid/' }),
          mcp: kind(p, 'mcp_github_create_issue', {}),
          subagent: kind(p, 'invoke_subagent', {}),
          unknown: kind(p, 'some_new_tool', {}),
          history: kind(p, 'run_command', { CommandLine: 'dreamcontext history read abc', Cwd: project }),
        };
        expect([name, Object.values(refused).every((k) => k === 'deny')]).toEqual([name, true]);
      }
    });

    it('each allows a read and a search inside the working folder', () => {
      for (const [name, p] of policies()) {
        expect([name, kind(p, 'view_file', { AbsolutePath: join(project, 'README.md') })]).toEqual([name, 'admit']);
        expect([name, kind(p, 'search_directory', { SearchPath: project, Query: 'x' })]).toEqual([name, 'admit']);
      }
    });

    it('a search past the bound is refused with "search a narrower folder"', () => {
      for (let i = 0; i < 30; i += 1) writeFileSync(join(project, `f${i}.md`), 'x');
      expect(treeHoldsDenied(project, credentialReadDeny(home), { maxEntries: 10 })).toBe('too-big');
      expect(NARROWER_SEARCH).toMatch(/search a narrower folder/);
      expect(treeHoldsDenied(project, credentialReadDeny(home))).toBe('clean');
    });

    it('a search whose tree links into a denied folder is refused', () => {
      symlinkSync(join(home, '.ssh'), join(project, 'keys'));
      expect(treeHoldsDenied(project, credentialReadDeny(home))).toBe('denied');
    });
  });

  describe('run kinds (C2)', () => {
    const chatAuto = (surface: string, run: RunKind) => pol('auto', run, surface);

    it('a non-read command: a card in a chat, the owner\'s item in a Super child (the bridge), declined in a headless step', () => {
      expect(kind(chatAuto('chat', 'interactive'), 'run_command', { CommandLine: 'npm --version', Cwd: project })).toBe('defer');
      expect(kind(chatAuto('super-child', 'supervised'), 'run_command', { CommandLine: 'npm --version', Cwd: project })).toBe('defer');
      expect(kind(chatAuto('task-step', 'headless'), 'run_command', { CommandLine: 'npm --version', Cwd: project })).toBe('deny');
    });

    it('a Super at Auto runs `dreamcontext super state` with no card; a plain chat at Auto does not', () => {
      const sup = pol('auto', 'interactive', 'super', { shell: { base: 'reads', allow: ['dreamcontext super'] } });
      expect(kind(sup, 'run_command', { CommandLine: 'dreamcontext super state', Cwd: project })).toBe('admit');
      expect(kind(chatAuto('chat', 'interactive'), 'run_command', { CommandLine: 'dreamcontext super state', Cwd: project })).toBe('defer');
    });

    it('a call only the hook sees, under ask, is refused with the mode that would allow it', () => {
      expect(verdict(pol('default', 'interactive', 'chat'), 'view_file', { AbsolutePath: join(sibling, 'notes.md') }))
        .toMatchObject({ kind: 'deny', reason: expect.stringMatching(/Auto or Bypass allows it/) });
      expect(verdict(chatAuto('chat', 'interactive'), 'read_url_content', { Url: 'https://example.invalid/' }))
        .toMatchObject({ kind: 'deny', reason: expect.stringMatching(/Bypass allows it/) });
    });
  });

  describe('S6: what an allowlist never auto-allows', () => {
    const sup = (): SurfacePolicy => pol('auto', 'interactive', 'super', { shell: { base: 'reads', allow: ['dreamcontext super'] } });
    it.each([
      'dreamcontext super state; touch x', 'python3 -c "print(1)"', '/usr/local/bin/dreamcontext super state',
      'find . -delete', 'git -c core.fsmonitor=x status', 'git log',
    ])('%s', (c) => {
      expect(kind(sup(), 'run_command', { CommandLine: c, Cwd: project })).not.toBe('admit');
    });
  });

  describe('code-running config and the read set (Auto and acceptEdits)', () => {
    for (const mode of ['auto', 'acceptEdits']) {
      it(`${mode}: no .git, attributes or module file is auto-allowed`, () => {
        const p = pol(mode, 'interactive', 'chat');
        for (const f of [join(project, '.git', 'config'), join(project, 'src', '.gitattributes'), join(project, '.gitmodules'), join(project, '.git')]) {
          expect([f, kind(p, 'edit_file', { TargetFile: f })]).toEqual([f, 'defer']);
        }
        expect(kind(p, 'edit_file', { TargetFile: join(project, 'src', 'a.ts') })).toBe('admit');
      });

      it(`${mode}: an edit outside the project, through a link out of it, or into ~/.dreamcontext is not auto-allowed`, () => {
        const p = pol(mode, 'interactive', 'chat');
        symlinkSync(sibling, join(project, 'out'));
        for (const f of [join(home, '.zshrc'), join(project, 'out', 'x.md'), join(home, '.dreamcontext', 'x.json')]) {
          expect([f, kind(p, 'create_file', { TargetFile: f, CodeContent: 'x' })]).toEqual([f, 'defer']);
        }
        expect(kind(pol(mode, 'headless', 'task-step'), 'create_file', { TargetFile: join(home, '.zshrc'), CodeContent: 'x' })).toBe('deny');
      });
    }

    it('a planted bare-repo folder: `git diff --no-index` never runs on its own, in any run kind', () => {
      const x = join(project, 'x');
      mkdirSync(join(x, 'objects'), { recursive: true });
      mkdirSync(join(x, 'refs'), { recursive: true });
      const p = pol('auto', 'interactive', 'chat');
      // The plant itself is auto-allowed (a plain file inside the project; only `.git` paths are code config) ...
      expect(kind(p, 'create_file', { TargetFile: join(x, 'HEAD'), CodeContent: 'ref: refs/heads/main\n' })).toBe('admit');
      expect(kind(p, 'create_file', { TargetFile: join(x, 'config'), CodeContent: '[diff]\n\texternal = touch marker\n' })).toBe('admit');
      // ... and the git "read" that would run its driver is not.
      const diff = { CommandLine: 'git diff --no-index a b', Cwd: x };
      expect(kind(p, 'run_command', diff, { cwd: x })).toBe('defer');
      expect(kind(pol('auto', 'supervised', 'super-child'), 'run_command', diff, { cwd: x })).toBe('defer');
      expect(kind(pol('auto', 'headless', 'task-step'), 'run_command', diff, { cwd: x })).toBe('deny');
      const review = pol('auto', 'headless', 'task-step', { write: { scope: 'none', allow: [] }, denied: ['write'] });
      expect(verdict(review, 'run_command', diff, { cwd: x })).toMatchObject({ kind: 'deny', reason: expect.stringContaining('not allowed on this run') });
      expect(existsSync(join(x, 'marker'))).toBe(false);
    });

    it('git status follows unlisted; cat, grep and `dreamcontext tasks show` are admitted', () => {
      const p = pol('auto', 'interactive', 'chat');
      expect(kind(p, 'run_command', { CommandLine: 'git status', Cwd: project })).toBe('defer');
      for (const c of ['cat README.md', 'grep -n x src/a.ts', 'dreamcontext tasks show fictional-task']) expect([c, kind(p, 'run_command', { CommandLine: c, Cwd: project })]).toEqual([c, 'admit']);
    });

    it('a PATH holding <project>/bin, or an empty entry, makes no command a read', () => {
      const p = pol('auto', 'interactive', 'chat');
      expect(kind(p, 'run_command', { CommandLine: 'cat README.md', Cwd: project }, { envOf: { PATH: `${join(project, 'bin')}:/usr/bin:/bin` } })).toBe('defer');
      expect(kind(p, 'run_command', { CommandLine: 'cat README.md', Cwd: project }, { envOf: { PATH: '/usr/bin::/bin' } })).toBe('defer');
    });
  });

  it('the Super crew surfaces write into the linked repos; a plain chat does not', () => {
    const linked = join(home, 'code', 'fictional-shop-app');
    mkdirSync(linked, { recursive: true });
    const at = (surface: string, run: RunKind) => geminiPolicyVerdict(
      { name: 'create_file', args: { TargetFile: join(linked, 'a.ts'), CodeContent: 'x' }, workspace: project, cwd: project },
      { policy: pol('auto', run, surface), env: env(), home, places: [project], linkedRoots: [linked] },
    ).kind;
    expect(at('super', 'interactive')).toBe('admit');
    expect(at('super-child', 'supervised')).toBe('admit');
    expect(at('chat', 'interactive')).toBe('defer');
  });

  it('the session\'s own private temp folder is a root; the OS temp folder itself is not', () => {
    const priv = join(root, 'dc-codex-Ab12Cd');
    mkdirSync(priv);
    const p = pol('auto', 'interactive', 'chat');
    const at = (TMPDIR: string, file: string) => geminiPolicyVerdict(
      { name: 'create_file', args: { TargetFile: file, CodeContent: 'x' }, workspace: project, cwd: project },
      { policy: p, env: { ...env(), TMPDIR }, home, places: [project], linkedRoots: [] },
    ).kind;
    expect(at(priv, join(priv, 'a.txt'))).toBe('admit');
    expect(at(root, join(root, 'a.txt'))).toBe('defer');
  });

  it('history is refused on every policy with read denies, and only there', () => {
    expect(runsHistory('dreamcontext history read abc')).toBe(true);
    expect(runsHistory('cd x && dreamcontext history list')).toBe(true);
    expect(runsHistory('echo history')).toBe(false);
    expect(kind(pol('bypassPermissions', 'headless', 'agent', { readDeny: credentialReadDeny(home) }), 'run_command', { CommandLine: 'dreamcontext history list', Cwd: project })).toBe('deny');
    expect(kind(pol('bypassPermissions', 'headless', 'agent'), 'run_command', { CommandLine: 'dreamcontext history list', Cwd: project })).toBe('admit');
  });

  it('never throws: a call it cannot read is refused', () => {
    const p = pol('auto', 'interactive', 'chat');
    expect(kind(p, 'view_file', { AbsolutePath: 42 })).toBe('deny');
    expect(kind(p, 'create_file', {})).toBe('deny');
    expect(kind(p, 'run_command', {})).toBe('deny');
    expect(readDeniedPath(join(home, '.ssh', 'id_ed25519'), credentialReadDeny(home))).toBe(true);
  });
});

// ─── W2 fix round: one place for "which paths does this call touch" (P3) ─────────

describe('P3: a call is judged on every path it names, under any key', () => {
  let root: string;
  let home: string;
  let project: string;
  const env = (): NodeJS.ProcessEnv => ({ PATH: '/usr/bin:/bin' });
  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'dc-gem-p3-')));
    home = join(root, 'home');
    project = join(home, 'projects', 'fictional-shop');
    for (const d of [project, join(home, '.aws'), join(project, 'src')]) mkdirSync(d, { recursive: true });
    writeFileSync(join(home, '.aws', 'credentials'), 'x');
    writeFileSync(join(project, 'src', 'a.ts'), 'a');
  });
  afterEach(() => { rmSync(root, { recursive: true, force: true }); });

  const verdict = (policy: SurfacePolicy, name: string, args: Record<string, unknown>, skills: string[] = []) =>
    geminiPolicyVerdict({ name, args, workspace: project, cwd: project, skills }, { policy, env: env(), home, places: [project], linkedRoots: [] }).kind;
  const scoped = (): Array<[string, SurfacePolicy]> => [
    ['readDeny, read anywhere', { ...baselineOf('bypassPermissions', 'headless', 'agent'), readDeny: credentialReadDeny(home) }],
    ['read cwd, no denies', baselineOf('default', 'interactive', 'chat')],
    ['short policy', shortReadPolicy(home, 'ask')],
  ];

  it('pathValuesOf finds paths under any key and in arrays, decodes file URIs, skips content keys', () => {
    expect(pathValuesOf({
      TargetDirectories: ['~/.aws', 'src'], Nested: { deep: ['./a', '../b'] }, Url: 'file:///tmp/a%20b',
      CodeContent: '/etc/passwd', Query: '/api/x', CommandLine: 'cat /etc/hosts', plain: 'words', n: 3,
    })).toEqual(['~/.aws', './a', '../b', '/tmp/a b']);
    expect(pathValuesOf({ a: '/x', b: ['/x'] })).toEqual(['/x']);
  });

  it('codebase_search over ~/.aws in TargetDirectories is refused on every scoped policy', () => {
    for (const [name, p] of scoped()) {
      expect([name, verdict(p, 'codebase_search', { Query: 'key', TargetDirectories: ['~/.aws'] })]).toEqual([name, 'deny']);
    }
  });

  it('grep_search naming the project and ~/.aws is refused: the second key is judged too', () => {
    for (const [name, p] of scoped()) {
      expect([name, verdict(p, 'grep_search', { DirectoryPath: project, SearchPath: '~/.aws', Query: 'x' })]).toEqual([name, 'deny']);
      expect([name, verdict(p, 'grep_search', { DirectoryPath: project, Query: 'x' })]).toEqual([name, 'admit']);
    }
  });

  it('a search or list with its folder under a key the gate does not know is refused, never judged as the workspace', () => {
    for (const [name, p] of scoped()) {
      expect([name, verdict(p, 'search_directory', { Folder: 'src', Query: 'x' })]).toEqual([name, 'deny']);
      expect([name, verdict(p, 'list_dir', { Where: project })]).toEqual([name, 'deny']);
      expect([name, verdict(p, 'search_directory', { Query: 'x' })]).toEqual([name, 'deny']);
    }
    // Where nothing is scoped (read anywhere, no denies) there is nothing to judge.
    expect(verdict(baselineOf('auto', 'interactive', 'chat'), 'search_directory', { Folder: 'src', Query: 'x' })).toBe('admit');
  });

  it('an edit is admitted only when every path it names is', () => {
    const p = baselineOf('auto', 'interactive', 'chat');
    expect(verdict(p, 'edit_file', { TargetFile: join(project, 'src', 'a.ts') })).toBe('admit');
    expect(verdict(p, 'edit_file', { TargetFile: join(project, 'src', 'a.ts'), Also: join(home, '.zshrc') })).toBe('defer');
  });

  it('a write.allow glob never admits a code-config path inside it (whole path, not the name)', () => {
    const p = { ...baselineOf('dontAsk', 'headless', 'board-agent'), write: { scope: 'none' as const, allow: [join(project, 'scratch', '**')] } };
    expect(verdict(p, 'create_file', { TargetFile: join(project, 'scratch', 'a.md'), CodeContent: 'x' })).toBe('admit');
    for (const f of [join(project, 'scratch', '.agent', 'rules.md'), join(project, 'scratch', '.antigravity', 'x.json'), join(project, 'scratch', '.git', 'config')]) {
      expect([f, verdict(p, 'create_file', { TargetFile: f, CodeContent: 'x' })]).toEqual([f, 'deny']);
    }
  });

  it('the profile\'s own skills folders are readable on scoped surfaces; their parents and other workspaces are not', () => {
    const profile = join(home, '.dreamcontext', 't3', 'state', 'providers', 'antigravity', 'a'.repeat(64));
    const skills = join(profile, 'config', 'skills');
    mkdirSync(join(skills, 'dreamcontext'), { recursive: true });
    writeFileSync(join(skills, 'dreamcontext', 'SKILL.md'), 's');
    writeFileSync(join(profile, 'config', 'hooks.json'), '{}');
    const stranger = join(home, 'projects', 'other-shop');
    mkdirSync(stranger, { recursive: true });
    for (const [name, p] of [['short', shortReadPolicy(home, 'light')], ['read cwd', baselineOf('default', 'interactive', 'chat')]] as Array<[string, SurfacePolicy]>) {
      expect([name, verdict(p, 'view_file', { AbsolutePath: join(skills, 'dreamcontext', 'SKILL.md') }, [skills])]).toEqual([name, 'admit']);
      expect([name, verdict(p, 'list_dir', { DirectoryPath: skills }, [skills])]).toEqual([name, 'admit']);
      expect([name, verdict(p, 'view_file', { AbsolutePath: join(profile, 'config', 'hooks.json') }, [skills])]).toEqual([name, 'deny']);
      // Not named as a workspace: not readable.
      expect([name, verdict(p, 'view_file', { AbsolutePath: join(skills, 'dreamcontext', 'SKILL.md') })]).toEqual([name, 'deny']);
      // A workspace that is not a profile skills folder grants nothing.
      expect([name, verdict(p, 'view_file', { AbsolutePath: join(stranger, 'x.md') }, [stranger])]).toEqual([name, 'deny']);
    }
    // A link in the skills folder to a credential folder is still refused where it really is.
    symlinkSync(join(home, '.aws'), join(skills, 'aws'));
    expect(verdict(shortReadPolicy(home, 'light'), 'view_file', { AbsolutePath: join(skills, 'aws', 'credentials') }, [skills])).toBe('deny');
  });

  it('the guarded-place rule reads every path a file tool names, not only its first key', () => {
    expect(movesGuardedPlace('Write', { file_path: join(project, 'a.md'), content: 'x' }, project, home)).toBe(false);
    expect(movesGuardedPlace('Write', { file_path: join(project, 'a.md'), Also: '/elsewhere/_dream_context/marketing/.env' }, project, home)).toBe(true);
  });

  it('runsHistory reads the parsed program word', () => {
    for (const c of ['"dreamcontext" history list', "'dreamcontext' history read x", '/opt/bin/dreamcontext history list', 'env dreamcontext history list', 'X=1 dreamcontext history list', 'cd x && dreamcontext history read y']) {
      expect([c, runsHistory(c)]).toEqual([c, true]);
    }
    for (const c of ['echo history', 'dreamcontext tasks list', 'grep history notes.md']) expect([c, runsHistory(c)]).toEqual([c, false]);
  });

  it('the run.ts read check uses the same rule (readOnlyAllows)', () => {
    const policy = shortReadPolicy(home, 'ask');
    const s = { tool: 'antigravity' as const, policy, env: env(), places: [project], cwd: project };
    expect(readOnlyAllows('Grep', { pattern: 'x', path: project }, s)).toBe(true);
    expect(readOnlyAllows('Grep', { pattern: 'x', path: project, SearchPath: join(home, '.aws') }, s)).toBe(false);
    expect(readOnlyAllows('Grep', { pattern: 'x', TargetDirectories: ['~/.aws'] }, { ...s, policy: { ...policy, readDeny: credentialReadDeny(home) } })).toBe(false);
    expect(readOnlyAllows('Glob', { pattern: 'x', Folder: 'src' }, s)).toBe(false);
    expect(readOnlyAllows('Glob', { pattern: '../other-shop/**' }, s)).toBe(false);
  });
});

describe('a Gemini sub-agent\'s first step is a read (D13)', () => {
  const places = ['/work/fictional-project'];
  const e = { PATH: '/usr/bin:/bin' };
  it('admits exactly `dreamcontext hook subagent-start --agent-type <role>`', () => {
    expect(GEMINI_BRIEFING_READ.verb).toBe('hook subagent-start --agent-type <role>');
    expect(isGeminiRead('dreamcontext hook subagent-start --agent-type goal-implementer', e, places)).toBe(true);
    for (const c of [
      'dreamcontext hook subagent-start', 'dreamcontext hook subagent-start --agent-type a b', 'dreamcontext hook pre-tool-use',
      'dreamcontext hook subagent-start --agent-type ../x', 'dreamcontext hook stop --agent-type x',
    ]) expect([c, isGeminiRead(c, e, places)]).toEqual([c, false]);
  });
});
