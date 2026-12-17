/**
 * Plan hafiza-v2-ayar C1, D11 and the build notes: doctor's memory version lines. A plain V1 brain
 * gets none (its output stays as before); a malformed mark is an error; a report with no mark is a
 * stopped press on the Mac that pressed (info), another Mac's unfinished press (info: no mark was
 * ever committed), or a mark removed by hand (warning: git once had it); move backups older than
 * 30 days are listed with their size (info, nothing deleted).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkMemoryVersion } from '../../../src/cli/commands/doctor.js';
import { memoryMarkPath } from '../../../src/lib/memory-version.js';
import { writeStoredReport } from '../../../src/lib/memory-v2-activate.js';
import { backupRoot, pressedAtValue } from '../../../src/migrations/0.50.4-memory-v2.js';
import { OWNER, makeFixture, type Fixture } from './fixture.js';

let f: Fixture;
beforeEach(() => { f = makeFixture(); });
afterEach(() => { f.done(); });

const report = { press: 'pabc123', at: '2026-12-17T10:00:00.000Z', by: OWNER, tagged: 3, leftForSleep: 0, backupDir: '/tmp/x', backupBytes: 10, recordsBefore: 0 };
const NOW = Date.parse('2026-12-17T10:00:00Z');

describe('doctor: memory version', () => {
  it('a plain V1 brain gets no line', () => {
    expect(checkMemoryVersion(f.root, f.home, NOW)).toEqual([]);
  });

  it('a mark that does not read cleanly is an error', () => {
    writeFileSync(memoryMarkPath(f.root), '{ not json');
    const [r] = checkMemoryVersion(f.root, f.home, NOW);
    expect(r).toMatchObject({ status: 'error', code: 'doctor/memory-mark-malformed' });
  });

  it('a V2 brain reads ok', () => {
    writeFileSync(memoryMarkPath(f.root), JSON.stringify({ version: 2, since: '2026-12-17T10:00:00Z', by: OWNER, requires: '0.50.6' }));
    const [r] = checkMemoryVersion(f.root, f.home, NOW);
    expect(r).toMatchObject({ status: 'ok' });
    expect(r!.message).toMatch(/^V2/);
  });

  it('a report with this Mac\'s press and no mark: a stopped press, press again (info)', () => {
    writeStoredReport(f.root, report);
    writeFileSync(join(f.root, 'state', '.brain-local.json'), JSON.stringify({ memoryV2PressedAt: pressedAtValue(report.at, report.press) }));
    const [r] = checkMemoryVersion(f.root, f.home, NOW);
    expect(r).toMatchObject({ status: 'info', code: 'doctor/memory-move-stopped' });
    expect(r!.message).toBe('A move to memory V2 stopped before it finished; press Move to V2 again (Settings › Memory › Memory search).');
  });

  it('a teammate: the report synced, no press here, no mark ever committed: started on another Mac (info)', () => {
    writeStoredReport(f.root, report);
    const [r] = checkMemoryVersion(f.root, f.home, NOW);
    expect(r).toMatchObject({ status: 'info', code: 'doctor/memory-move-elsewhere' });
    expect(r!.message).toMatch(/^A move to memory V2 was started on another Mac and has not finished/);
  });

  it('a press of this Mac overtaken by another Mac\'s report reads as elsewhere, not as stopped here', () => {
    writeStoredReport(f.root, report);
    writeFileSync(join(f.root, 'state', '.brain-local.json'), JSON.stringify({ memoryV2PressedAt: pressedAtValue(report.at, 'pother') }));
    const [r] = checkMemoryVersion(f.root, f.home, NOW);
    expect(r).toMatchObject({ code: 'doctor/memory-move-elsewhere' });
  });

  it('a report with no mark, where git once had the mark: removed by hand (warning)', () => {
    const git = (...a: string[]): void => { execFileSync('git', ['-C', f.root, '-c', 'user.name=t', '-c', 'user.email=t@example.test', '-c', 'commit.gpgsign=false', ...a], { stdio: 'ignore' }); };
    git('init', '-q');
    writeFileSync(memoryMarkPath(f.root), JSON.stringify({ version: 2, since: '2026-12-17T10:00:00Z', by: OWNER, requires: '0.50.6' }));
    git('add', 'core/memory.json');
    git('commit', '-q', '-m', 'mark');
    rmSync(memoryMarkPath(f.root));
    writeStoredReport(f.root, report);
    const [r] = checkMemoryVersion(f.root, f.home, NOW);
    expect(r).toMatchObject({ status: 'warn', code: 'doctor/memory-mark-removed' });
  });

  it('lists move backups older than 30 days with their size, on a moved brain', () => {
    writeFileSync(memoryMarkPath(f.root), JSON.stringify({ version: 2, since: '2026-12-17T10:00:00Z', by: OWNER, requires: '0.50.6' }));
    const base = backupRoot(f.home);
    const old = join(base, 'lantern-20261101-000000-pold');
    const fresh = join(base, 'lantern-20261216-000000-pnew');
    for (const d of [old, fresh]) { mkdirSync(d, { recursive: true }); writeFileSync(join(d, 'manifest.json'), '{"completed":true}'); }
    const t = new Date(NOW - 40 * 24 * 60 * 60 * 1000);
    utimesSync(old, t, t);
    const lines = checkMemoryVersion(f.root, f.home, NOW);
    const b = lines.find((l) => l.code === 'doctor/memory-backups-old');
    expect(b).toMatchObject({ status: 'info' });
    expect(b!.message).toMatch(/^1 memory move backup older than 30 days \(\d+ B in all\)/);
    expect((b!.evidence as { folders: string[] }).folders).toEqual(['lantern-20261101-000000-pold']);
  });
});
