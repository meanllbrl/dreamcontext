import { describe, expect, it } from 'vitest';
import { etimeSeconds, findOrphanServers } from '../../src/lib/builder-tools.js';
import { builderLoad, type BuilderDeps } from '../../src/cli/commands/builder.js';

// Verify-harness servers left behind by a script that died (plan hiz-agir-sira C5): found by shape,
// orphaned and 2 h+ old only, and killed only with --reap, by process group.

const W = '/Users/x/.claude-worktrees/dc-a';
const SRC_API = `npm exec tsx ${W}/src/cli/index.ts dashboard --no-open -p 63766`;
const DIST_API = `node ${W}/dist/index.js dashboard --no-open -p 51234`;
const VITE = `node ${W}/dashboard/node_modules/.bin/vite --port 63787 --strictPort --host 127.0.0.1`;
const row = (pid: number, ppid: number, pgid: number, etime: string, cmd: string) => `${String(pid).padStart(5)} ${String(ppid).padStart(5)} ${String(pgid).padStart(5)} ${etime} ${cmd}`;

describe('etimeSeconds', () => {
  it('reads the three ps forms and nothing else', () => {
    expect(etimeSeconds('02-02:31:36')).toBe(((2 * 24 + 2) * 60 + 31) * 60 + 36);
    expect(etimeSeconds('03:00:00')).toBe(10_800);
    expect(etimeSeconds('59:59')).toBe(3_599);
    for (const bad of ['', 'abc', '1-59:59', '25:00:00', '99:99', '-01:00', '1:2:3:4']) expect(etimeSeconds(bad)).toBeNull();
  });
});

describe('findOrphanServers', () => {
  it('finds each harness shape when orphaned and 2 h+ old', () => {
    const ps = [
      row(6938, 1, 6938, '02-02:44:45', SRC_API),
      row(7035, 1, 7035, '02:00:00', VITE),
      row(7100, 1, 7100, '1-00:00:01', DIST_API),
      row(6969, 6938, 6938, '02-02:44:44', `node /x/tsx ${W}/src/cli/index.ts dashboard --no-open -p 63766`),
    ].join('\n');
    expect(findOrphanServers(ps)).toEqual([
      { pid: 6938, pgid: 6938, etime: '02-02:44:45', command: SRC_API },
      { pid: 7035, pgid: 7035, etime: '02:00:00', command: VITE },
      { pid: 7100, pgid: 7100, etime: '1-00:00:01', command: DIST_API },
    ]);
  });

  it('never a live parent, a young one, another shape, a malformed etime or row', () => {
    const ps = [
      row(10, 4242, 10, '03-00:00:00', SRC_API),                    // live parent: a running script
      row(11, 1, 11, '01:59:59', VITE),                              // younger than 2 h
      row(12, 1, 12, '03-00:00:00', `node ${W}/dashboard/node_modules/.bin/vite --port 5173`), // the owner's own vite
      row(13, 1, 13, '03-00:00:00', `node ${W}/dist/index.js dashboard -p 4000`), // no --no-open
      row(14, 1, 14, '03-00:00:00', `/opt/homebrew/bin/node /u/bin/dreamcontext dashboard --port 53698 --no-open --launcher`), // the Mac app's
      row(15, 1, 15, 'soon', SRC_API),                               // malformed etime
      'garbage line',
      '',
    ].join('\n');
    expect(findOrphanServers(ps)).toEqual([]);
  });
});

describe('builder load: servers', () => {
  const mk = (ps: () => string, after?: () => string) => {
    const out: string[] = [];
    const err: string[] = [];
    const killed: number[] = [];
    let reads = 0;
    const deps: BuilderDeps = {
      cwd: () => W, print: (l) => out.push(l), printErr: (l) => err.push(l), ps: () => '',
      kill: (pid) => { killed.push(pid); },
      psGroups: () => { reads += 1; return reads > 1 && after ? after() : ps(); },
      reapPauseMs: 0,
    };
    return { deps, out, err, killed };
  };
  const ps = [row(6938, 1, 6938, '02-02:44:45', SRC_API), row(7200, 1, 9999, '03:00:00', VITE)].join('\n');

  it('lists without --reap and kills nothing', async () => {
    const t = mk(() => ps);
    await builderLoad(t.deps, {});
    expect(t.out.filter((l) => l.startsWith('orphan server pid'))).toHaveLength(2);
    expect(t.killed).toEqual([]);
  });

  it('--reap kills a group leader by its group and a stray member by its pid, then names survivors', async () => {
    const t = mk(() => ps, () => row(7200, 1, 9999, '03:00:02', VITE));
    await builderLoad(t.deps, { reap: true });
    expect(t.killed).toEqual([-6938, 7200]);
    expect(t.out.filter((l) => l.startsWith('reaped server pid'))).toHaveLength(2);
    expect(t.out).toContain('still alive: server pid 7200 (SIGTERM sent; check it again or end it by hand)');
    expect(t.out.join('\n')).not.toMatch(/still alive: server pid 6938/);
  });

  it('a kill that is refused says so; a failed ps prints "not checked" and the checkers still ran', async () => {
    const t = mk(() => ps);
    t.deps.kill = () => { throw Object.assign(new Error('no'), { code: 'EPERM' }); };
    await builderLoad(t.deps, { reap: true });
    expect(t.out.filter((l) => /\(not reaped: EPERM\)$/.test(l))).toHaveLength(2);
    const f = mk(() => { throw new Error('ps gone'); });
    await builderLoad(f.deps, {});
    expect(f.err).toContain('servers: not checked (ps gone)');
    expect(f.out[0]).toMatch(/^cores \d+ load1 /);
  });
});
