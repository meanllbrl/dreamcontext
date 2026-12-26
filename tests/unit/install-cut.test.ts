/**
 * kesim-geri-donus K4 (C11, C12): `npm run install:cut` accepts `super returns` only as a receipt
 * of exactly what it asked, and stops before any `npm pack` / `npm i` with the reason named. Every
 * command is stubbed: nothing is built or installed.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PART_SIZE, checkReceipt, cleanNpmEnv, installCut, knownNpms, lockPrefix, npmCandidates, parseArgs, planParts, readStamp } from '../../scripts/install-cut.mjs';

const PIN = 'a'.repeat(40);
const OLD = 'b'.repeat(40);
let dir: string;
let cwd: string;
let globalRoot: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'install-cut-'));
  cwd = join(dir, 'wt');
  mkdirSync(join(cwd, 'dist'), { recursive: true });
  globalRoot = join(dir, 'global');
  mkdirSync(join(globalRoot, 'dreamcontext', 'dist'), { recursive: true });
  writeFileSync(join(globalRoot, 'dreamcontext', 'package.json'), '{}');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const report = (o: { from?: string; asked?: Array<{ npm: string; installed: string }>; rows?: unknown[]; errors?: unknown[]; awaiting?: unknown[] } = {}) => JSON.stringify({
  from: { ref: PIN, sha: o.from ?? PIN }, dev: null, error: 'no remote dev', awaiting: o.awaiting ?? [],
  drops: { asked: o.asked ?? [{ npm: '/n/npm', installed: OLD }], rows: o.rows ?? [{ npm: '/n/npm', installed: OLD, source: 'flag', groups: [] }], errors: o.errors ?? [] },
});

const k = (cmd: string, args: string[]) => `${cmd} ${args.join(' ')}`;
type Call = { cmd: string; args: string[]; env?: Record<string, string> };
function stubRun(o: { dirty?: boolean; stamp?: string | null; installedStamp?: string | null; returns?: string; failInstall?: boolean; noLand?: boolean } = {}) {
  const calls: Call[] = [];
  const run = (cmd: string, args: string[], opts?: { env?: Record<string, string> }) => {
    calls.push({ cmd, args, ...(opts?.env ? { env: opts.env } : {}) });
    const line = k(cmd, args);
    if (line === 'git rev-parse --verify HEAD') return { code: 0, stdout: `${PIN}\n`, stderr: '' };
    if (line === 'git status --porcelain') return { code: 0, stdout: o.dirty ? ' M x.ts\n' : '', stderr: '' };
    if (line === 'npm run build') {
      if (o.stamp !== null) writeFileSync(join(cwd, 'dist', 'build-commit.json'), JSON.stringify({ sha: o.stamp ?? PIN, branch: 'super/cut', dirty: false, builtAt: 'x' }));
      return { code: 0, stdout: '', stderr: '' };
    }
    if (line.endsWith(' prefix -g')) return { code: 0, stdout: `${join(globalRoot, '..')}\n`, stderr: '' };
    if (line.endsWith(' root -g')) {
      if (o.installedStamp !== null) writeFileSync(join(globalRoot, 'dreamcontext', 'dist', 'build-commit.json'), JSON.stringify({ sha: o.installedStamp ?? OLD, branch: 'super/old', dirty: false, builtAt: 'x' }));
      return { code: 0, stdout: `${globalRoot}\n`, stderr: '' };
    }
    if (cmd === 'git' && args[0] === 'cat-file') return { code: 0, stdout: '', stderr: '' };
    if (cmd === 'git' && args[0] === 'rev-parse') return { code: 0, stdout: `${OLD}\n`, stderr: '' };
    if (args.includes('returns')) return { code: 0, stdout: o.returns ?? report(), stderr: '' };
    if (line === 'pgrep -f dreamcontext-desktop') return { code: 1, stdout: '', stderr: '' };
    if (line === 'npm pack --silent') return { code: 0, stdout: 'dreamcontext-1.0.0.tgz\n', stderr: '' };
    if (args[0] === 'i' && args[1] === '-g') {
      if (!o.failInstall && !o.noLand) writeFileSync(join(globalRoot, 'dreamcontext', 'dist', 'build-commit.json'), JSON.stringify({ sha: PIN, branch: 'super/cut', dirty: false, builtAt: 'x' }));
      return { code: o.failInstall ? 1 : 0, stdout: '', stderr: '' };
    }
    return { code: 0, stdout: '', stderr: '' };
  };
  return { run, calls };
}
const go = async (s: ReturnType<typeof stubRun>, argv: string[] = []) => {
  const out: string[] = [];
  const code = await installCut({ cwd, argv, run: s.run, log: (l: string) => out.push(l), warn: (l: string) => out.push(l), npms: ['/n/npm'] });
  return { code, out: out.join('\n'), installed: s.calls.some((c) => c.args[0] === 'i'), packed: s.calls.some((c) => c.args[0] === 'pack') };
};

describe('parseArgs', () => {
  it('reads --installed-from and --accept-drop, refuses the rest', () => {
    const a = parseArgs(['--installed-from', '/a/npm=main', '--installed-from=/b/npm=HEAD~1', '--accept-drop', 'eski deney']);
    expect([...a.installedFrom]).toEqual([['/a/npm', 'main'], ['/b/npm', 'HEAD~1']]);
    expect(a.acceptDrop).toBe('eski deney');
    expect(() => parseArgs(['--force'])).toThrow(/unknown/);
    expect(() => parseArgs(['--installed-from', 'nope'])).toThrow(/<npm>=<ref>/);
    expect(() => parseArgs(['--accept-drop', '  '])).toThrow(/reason/);
  });
});

describe('npmCandidates', () => {
  it('every distinct real npm on PATH plus npm_execpath\'s, one per real file', () => {
    const a = join(dir, 'a'); const b = join(dir, 'b'); const c = join(dir, 'p', 'bin');
    for (const d of [a, b, c]) mkdirSync(d, { recursive: true });
    writeFileSync(join(a, 'npm'), ''); symlinkSync(join(a, 'npm'), join(b, 'npm')); writeFileSync(join(c, 'npm'), '');
    const exec = join(dir, 'p', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js');
    expect(npmCandidates({ PATH: [a, b].join(':'), npm_execpath: exec }, 'darwin')).toEqual([join(a, 'npm'), join(c, 'npm')]);
  });
});

describe('readStamp', () => {
  it('refuses a symlinked stamp', () => {
    writeFileSync(join(dir, 'real.json'), JSON.stringify({ sha: PIN }));
    symlinkSync(join(dir, 'real.json'), join(cwd, 'dist', 'build-commit.json'));
    expect(readStamp(cwd)).toBeNull();
  });
});

describe('checkReceipt', () => {
  const asked = [{ npm: '/n/npm', sha: OLD }];
  it('only the exact receipt passes', () => {
    expect(checkReceipt(report(), { pinned: PIN, asked }).ok).toBe(true);
    expect(checkReceipt('not json', { pinned: PIN, asked }).reason).toMatch(/JSON/);
    expect(checkReceipt(report({ from: OLD }), { pinned: PIN, asked }).reason).toMatch(/pinned/);
    expect(checkReceipt(report({ asked: [{ npm: '/other', installed: OLD }] }), { pinned: PIN, asked }).reason).toMatch(/another set/);
    expect(checkReceipt(report({ errors: [{ npm: '/n/npm', error: 'boom' }] }), { pinned: PIN, asked }).reason).toMatch(/boom/);
    expect(checkReceipt(report({ rows: [] }), { pinned: PIN, asked }).reason).toMatch(/no single drops row/);
  });
});

describe('installCut', () => {
  it('a dirty worktree stops before the build', async () => {
    const s = stubRun({ dirty: true });
    const r = await go(s);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/uncommitted/);
    expect(s.calls.some((c) => c.args.join(' ') === 'run build')).toBe(false);
  });

  it('a stamp that is not the pinned commit stops', async () => {
    const r = await go(stubRun({ stamp: OLD }));
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/not the pinned/);
    expect(r.packed).toBe(false);
  });

  it('an installed CLI without a stamp stops unless --installed-from names it (D7)', async () => {
    let r = await go(stubRun({ installedStamp: null }));
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/no build stamp: name what it holds with --installed-from \/n\/npm=<ref>/);
    r = await go(stubRun({ installedStamp: null }), ['--installed-from', '/n/npm=super/old']);
    expect(r.code).toBe(0);
  });

  it('the path guards over what changed since the installed build run before the install; red stops it', async () => {
    // Red first: a green run leaves its part marked as passed on this commit.
    for (const red of [true, false]) {
      const base = stubRun();
      const run = (cmd: string, args: string[], o?: { env?: Record<string, string> }) => {
        if (args[1] === 'builder' && args[2] === 'guards') { base.calls.push({ cmd, args }); return { code: 0, stdout: 'tests/unit/css-motion-guard.test.ts\n', stderr: '' }; }
        if (cmd === 'npx' && args[0] === 'vitest') { base.calls.push({ cmd, args }); return { code: red ? 1 : 0, stdout: '', stderr: '' }; }
        return base.run(cmd, args, o);
      };
      const out: string[] = [];
      const code = await installCut({ cwd, argv: [], run, log: (l: string) => out.push(l), warn: (l: string) => out.push(l), npms: ['/n/npm'] });
      // A job's install: its related tests only (`--named`), owner 2026-12-20.
      expect(base.calls.find((c) => c.args[2] === 'guards')!.args).toEqual(['dist/index.js', 'builder', 'guards', '--since', OLD, '--named']);
      expect(base.calls.find((c) => c.cmd === 'npx')!.args).toContain('tests/unit/css-motion-guard.test.ts');
      expect(code).toBe(red ? 1 : 0);
      expect(base.calls.some((c) => c.args[0] === 'pack')).toBe(!red);
      if (red) expect(out.join('\n')).toMatch(/path guard tests are red/);
    }
  });

  it('a long end-to-end file is a part of its own, and every file runs once', () => {
    const unit = Array.from({ length: PART_SIZE + 1 }, (_, i) => `tests/unit/f${i}.test.ts`);
    const long = ['tests/integration/a.e2e.test.ts', 'tests/integration/b.e2e.test.ts'];
    const parts = planParts([long[0], ...unit, long[1]]);
    expect(parts.map((p: string[]) => p.length)).toEqual([PART_SIZE, 1, 1, 1]);
    expect(parts.slice(2)).toEqual([[long[0]], [long[1]]]);
    expect(parts.flat().sort()).toEqual([...unit, ...long].sort());
  });

  it('a long list runs in parts; out of time is not red; a passed part is not run again', async () => {
    const files = Array.from({ length: PART_SIZE * 2 + 5 }, (_, i) => `tests/unit/f${String(i).padStart(4, '0')}.test.ts`);
    const runWith = async (second: { code: number; timedOut?: boolean; signal?: string } | null) => {
      const base = stubRun();
      const parts: string[][] = [];
      const run = (cmd: string, args: string[], o?: { env?: Record<string, string> }) => {
        if (args[1] === 'builder' && args[2] === 'guards') return { code: 0, stdout: `${files.join('\n')}\n`, stderr: '' };
        if (k(cmd, args) === 'git rev-parse --git-common-dir') return { code: 0, stdout: `${join(dir, 'common')}\n`, stderr: '' };
        if (cmd === 'npx') {
          parts.push(args.slice(4));
          const bad = second && args[4] === files[PART_SIZE];
          return { stdout: '', stderr: '', ...(bad ? second : { code: 0 }) };
        }
        return base.run(cmd, args, o);
      };
      const out: string[] = [];
      const code = await installCut({ cwd, argv: [], run, log: (l: string) => out.push(l), warn: (l: string) => out.push(l), npms: ['/n/npm'] });
      return { code, parts, out: out.join('\n'), packed: base.calls.some((c) => c.args[0] === 'pack') };
    };
    let r = await runWith({ code: 1, timedOut: true, signal: 'SIGTERM' });
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/part 2 of 3 .* ran out of time/);
    expect(r.out).not.toMatch(/tests are red/);
    expect(r.parts).toHaveLength(2);
    expect(r.packed).toBe(false);
    r = await runWith({ code: 1, signal: 'SIGKILL' });
    expect(r.out).toMatch(/was killed \(SIGKILL\)/);
    expect(r.out).not.toMatch(/tests are red/);
    r = await runWith({ code: 1 });
    expect(r.out).toMatch(/tests are red in part 2 of 3/);
    expect(r.out).toMatch(/part 1 of 3 .* already passed/);
    expect(r.packed).toBe(false);
    r = await runWith(null);
    expect(r.code).toBe(0);
    expect(r.parts.flat()).toEqual(files.slice(PART_SIZE));
    r = await runWith(null);
    expect(r.parts).toHaveLength(0);
    expect(r.packed).toBe(true);
  });

  it('a clean build of the pinned commit already in dist is not built again', async () => {
    mkdirSync(join(cwd, 'dist'), { recursive: true });
    writeFileSync(join(cwd, 'dist', 'build-commit.json'), JSON.stringify({ sha: PIN, branch: 'super/cut', dirty: false, builtAt: 'x' }));
    const base = stubRun();
    const out: string[] = [];
    expect(await installCut({ cwd, argv: [], run: base.run, log: (l: string) => out.push(l), warn: (l: string) => out.push(l), npms: ['/n/npm'] })).toBe(0);
    expect(base.calls.some((c) => c.cmd === 'npm' && c.args.join(' ') === 'run build')).toBe(false);
    expect(out.join('\n')).toMatch(/already a clean build/);
    // A dirty one is built again.
    writeFileSync(join(cwd, 'dist', 'build-commit.json'), JSON.stringify({ sha: PIN, branch: 'super/cut', dirty: true, builtAt: 'x' }));
    const again = stubRun();
    expect(await installCut({ cwd, argv: [], run: again.run, log: () => {}, warn: () => {}, npms: ['/n/npm'] })).toBe(0);
    expect(again.calls.some((c) => c.cmd === 'npm' && c.args.join(' ') === 'run build')).toBe(true);
  });

  it('a stamp of the pinned commit does not skip the build when the built UI is older than its sources', async () => {
    spawnSync('git', ['init', '-q'], { cwd }); // the staleness check asks git for the sources
    for (const [rel, at] of [['dashboard/index.html', 1], ['dashboard/src/a.tsx', 3], ['dashboard/dist/index.html', 2], ['dist/index.js', 4], ['dist/dashboard/index.html', 4]] as const) {
      mkdirSync(join(cwd, rel, '..'), { recursive: true });
      writeFileSync(join(cwd, rel), 'x');
      utimesSync(join(cwd, rel), at * 1000, at * 1000);
    }
    writeFileSync(join(cwd, 'dist', 'build-commit.json'), JSON.stringify({ sha: PIN, branch: 'super/cut', dirty: false, builtAt: 'x' }));
    const s = stubRun();
    const r = await go(s);
    expect(r.out).toMatch(/building again: dashboard\/dist\/index\.html is older than dashboard\/src\/a\.tsx/);
    expect(s.calls.some((c) => c.cmd === 'npm' && c.args.join(' ') === 'run build')).toBe(true);
  });

  it('a release (--release "<why>") runs every path guard, folder walkers too', async () => {
    const base = stubRun();
    const run = (cmd: string, args: string[], o?: { env?: Record<string, string> }) => {
      if (args[1] === 'builder' && args[2] === 'guards') { base.calls.push({ cmd, args }); return { code: 0, stdout: '', stderr: '' }; }
      return base.run(cmd, args, o);
    };
    const out: string[] = [];
    const code = await installCut({ cwd, argv: ['--release', 'beta 0.51.0 cut'], run, log: (l: string) => out.push(l), warn: (l: string) => out.push(l), npms: ['/n/npm'] });
    expect(code).toBe(0);
    expect(base.calls.find((c) => c.args[2] === 'guards')!.args).toEqual(['dist/index.js', 'builder', 'guards', '--since', OLD]);
    expect(out.join('\n')).toMatch(/release \(beta 0\.51\.0 cut\): every path guard runs/);
  });

  it('a drop stops it with every group named; --accept-drop installs and writes the why into the stamp', async () => {
    const dropping = report({ rows: [{ npm: '/n/npm', installed: OLD, source: 'stamp', groups: [{ name: 'super/telegram-fix', commits: [{ sha: 'c'.repeat(40), subject: 'fix tg cards' }] }] }] });
    let r = await go(stubRun({ returns: dropping }));
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/super\/telegram-fix/);
    expect(r.out).toMatch(/fix tg cards/);
    expect(r.packed).toBe(false);
    expect(r.installed).toBe(false);
    r = await go(stubRun({ returns: dropping }), ['--accept-drop', 'sahip: eski deney']);
    expect(r.code).toBe(0);
    expect(r.installed).toBe(true);
    const st = JSON.parse(readFileSync(join(cwd, 'dist', 'build-commit.json'), 'utf-8'));
    expect(st.acceptedDrops).toMatchObject({ why: 'sahip: eski deney', rows: [{ npm: '/n/npm', groups: ['super/telegram-fix'] }] });
  });

  it('a clean receipt installs the tarball with the npm that had the package; a failing install says who holds what', async () => {
    let r = await go(stubRun());
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/installed a{12} with 1 npm/);
    r = await go(stubRun({ failInstall: true }));
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/\/n\/npm still holds b{12}/);
  });

  it('a prefix that did not land on the pinned commit fails loudly, with a proof line per prefix', async () => {
    let r = await go(stubRun());
    expect(r.out).toMatch(/proof .*: a{12}/);
    r = await go(stubRun({ noLand: true }));
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/not on a{12}.*holds b{12}/);
  });

  it('every npm is run with a clean env and its own explicit --prefix', async () => {
    const s = stubRun();
    await installCut({ cwd, argv: [], run: s.run, log: () => {}, warn: () => {}, npms: ['/n/npm'], env: { PATH: '/usr/bin', npm_config_prefix: '/wrong', NPM_CONFIG_PREFIX: '/wrong' } });
    const inst = s.calls.find((c) => c.args[0] === 'i')!;
    expect(inst.args.slice(0, 4)).toEqual(['i', '-g', '--prefix', join(globalRoot, '..')]);
    expect(Object.keys(inst.env ?? {}).filter((k) => /^npm_config|^NPM_CONFIG/i.test(k))).toEqual([]);
    expect(inst.env?.PATH?.startsWith('/n:')).toBe(true);
  });

  it('two npms with one prefix are one install; two prefixes are two', async () => {
    const other = join(dir, 'other'); const pkg = join(other, 'lib', 'node_modules', 'dreamcontext');
    mkdirSync(join(pkg, 'dist'), { recursive: true });
    writeFileSync(join(pkg, 'package.json'), '{}');
    writeFileSync(join(pkg, 'dist', 'build-commit.json'), JSON.stringify({ sha: OLD }));
    const base = stubRun();
    const rep = report({ asked: [{ npm: '/n/npm', installed: OLD }, { npm: '/o/npm', installed: OLD }], rows: [{ npm: '/n/npm', installed: OLD, groups: [] }, { npm: '/o/npm', installed: OLD, groups: [] }] });
    const run = (cmd: string, args: string[], o?: { env?: Record<string, string> }) => {
      if (args.includes('returns')) return { code: 0, stdout: rep, stderr: '' };
      if (cmd === '/o/npm' && args[0] === 'prefix') return { code: 0, stdout: `${other}\n`, stderr: '' };
      if (cmd === '/o/npm' && args[0] === 'root') return { code: 0, stdout: `${join(other, 'lib', 'node_modules')}\n`, stderr: '' };
      if (cmd === '/o/npm' && args[0] === 'i') { writeFileSync(join(pkg, 'dist', 'build-commit.json'), JSON.stringify({ sha: PIN })); return { code: 0, stdout: '', stderr: '' }; }
      return base.run(cmd, args, o);
    };
    const out: string[] = [];
    const code = await installCut({ cwd, argv: [], run, log: (l: string) => out.push(l), warn: (l: string) => out.push(l), npms: ['/n/npm', '/n/npm2', '/o/npm'] });
    expect(code).toBe(0);
    expect(base.calls.filter((c) => c.args[0] === 'i')).toHaveLength(1);
    expect(out.join('\n')).toMatch(/same prefix/);
    expect(out.join('\n')).toMatch(/installed a{12} with 2 npm/);
    expect(out.filter((l) => l.includes('proof'))).toHaveLength(2);
  });
});

describe('cleanNpmEnv / knownNpms', () => {
  it('drops inherited npm config and puts the npm\'s own bin first', () => {
    const e = cleanNpmEnv({ PATH: '/usr/bin', npm_config_prefix: '/x', npm_execpath: '/y', NPM_CONFIG_CACHE: '/z', HOME: '/h' }, '/nvm/22/bin/npm', 'darwin');
    expect(e).toEqual({ PATH: '/nvm/22/bin:/usr/bin', HOME: '/h' });
  });
  it('finds every nvm node npm that exists', () => {
    for (const v of ['v20.1.0', 'v22.2.0']) { mkdirSync(join(dir, 'nvm', 'versions', 'node', v, 'bin'), { recursive: true }); writeFileSync(join(dir, 'nvm', 'versions', 'node', v, 'bin', 'npm'), ''); }
    const got = knownNpms({ NVM_DIR: join(dir, 'nvm') }, 'darwin');
    expect(got).toContain(join(dir, 'nvm', 'versions', 'node', 'v20.1.0', 'bin', 'npm'));
    expect(got).toContain(join(dir, 'nvm', 'versions', 'node', 'v22.2.0', 'bin', 'npm'));
  });
});


describe('install-time ancestry guard (20 Dec: two cuts overwrote each other)', () => {
  const OTHER = 'd'.repeat(40);
  // The stamp changes between step 3 and the install: another cut landed in the gap.
  const racing = (o: { ancestor: boolean; unreadable?: boolean }) => {
    const base = stubRun();
    const stamp = join(globalRoot, 'dreamcontext', 'dist', 'build-commit.json');
    const run = (cmd: string, args: string[], opts?: { env?: Record<string, string> }) => {
      if (args[0] === 'pack') {
        if (o.unreadable) writeFileSync(stamp, 'not json'); else writeFileSync(stamp, JSON.stringify({ sha: OTHER }));
      }
      if (cmd === 'git' && args[0] === 'merge-base') return { code: o.ancestor ? 0 : 1, stdout: '', stderr: '' };
      if (cmd === 'git' && args[0] === 'log') return { code: 0, stdout: 'abc1234 fix sidebar\n', stderr: '' };
      return base.run(cmd, args, opts);
    };
    return { run, calls: base.calls };
  };

  it('stops before npm i when what the prefix holds now is not an ancestor, naming the lost commits', async () => {
    const r = await go(racing({ ancestor: false }));
    expect(r.code).toBe(1);
    expect(r.installed).toBe(false);
    expect(r.out).toMatch(/would LOSE/);
    expect(r.out).toMatch(/abc1234 fix sidebar/);
    expect(r.out).toMatch(/another install landed meanwhile/);
    expect(r.out).toMatch(/Merge the branch/);
  });

  it('--accept-drop is the explicit rollback for a build the owner saw, but never covers one that landed since', async () => {
    let r = await go(racing({ ancestor: false }), ['--accept-drop', 'sahip: geri dön']);
    expect(r.code).toBe(1);
    expect(r.installed).toBe(false);
    expect(r.out).toMatch(/does not cover a build that landed/);
    // the stamp did not move since step 3 (the owner was shown it), only the ancestry says no
    const base = stubRun();
    const run = (cmd: string, args: string[], o?: { env?: Record<string, string> }) => (cmd === 'git' && args[0] === 'merge-base') ? { code: 1, stdout: '', stderr: '' } : base.run(cmd, args, o);
    r = await go({ run, calls: base.calls }, ['--accept-drop', 'sahip: geri dön']);
    expect(r.code).toBe(0);
    expect(r.installed).toBe(true);
    expect(r.out).toMatch(/rolled back on the owner's word/);
  });

  it('a readable stamp naming a commit this repo does not have stops too', async () => {
    const base = stubRun();
    const run = (cmd: string, args: string[], o?: { env?: Record<string, string> }) => {
      if (args[0] === 'pack') writeFileSync(join(globalRoot, 'dreamcontext', 'dist', 'build-commit.json'), JSON.stringify({ sha: OTHER }));
      if (cmd === 'git' && args[0] === 'cat-file' && args[2] === `${OTHER}^{commit}`) return { code: 1, stdout: '', stderr: '' };
      return base.run(cmd, args, o);
    };
    const r = await go({ run, calls: base.calls });
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/not a commit of this repo/);
    expect(r.installed).toBe(false);
  });

  it('an ancestor now (a newer installed build the cut contains) installs without a word', async () => {
    const r = await go(racing({ ancestor: true }));
    expect(r.code).toBe(0);
    expect(r.installed).toBe(true);
  });

  it('an unreadable stamp at install time warns and installs', async () => {
    const r = await go(racing({ ancestor: false, unreadable: true }));
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/unreadable at install time/);
  });
});

describe('lockPrefix', () => {
  it('a second install waits for the first, steals a dead owner lock, releases on unlock', async () => {
    const d = mkdtempSync(join(tmpdir(), 'ic-lock-'));
    try {
      const un1 = await lockPrefix('/p', { dir: d });
      let slept = 0;
      const un2 = await lockPrefix('/p', { dir: d, sleep: async () => { if (++slept === 2) un1(); }, alive: () => true });
      expect(slept).toBe(2);
      un2();
      const un3 = await lockPrefix('/p', { dir: d });
      const un4 = await lockPrefix('/p', { dir: d, alive: () => false, sleep: async () => {} });
      un4(); un3();
      const un5 = await lockPrefix('/p', { dir: d });
      await expect(lockPrefix('/p', { dir: d, alive: () => true, waitMs: -1, sleep: async () => {} })).rejects.toThrow(/holds/);
      un5();
      // an unlock after the lock was stolen must not remove the new owner's lock
      const old = await lockPrefix('/q', { dir: d });
      const lockDir = readdirSync(d).find((n) => n.endsWith('.lock'))!;
      writeFileSync(join(d, lockDir, 'pid'), '999999');
      old();
      expect(readdirSync(d).filter((n) => n.endsWith('.lock'))).toHaveLength(1);
    } finally { rmSync(d, { recursive: true, force: true }); }
  });
});
