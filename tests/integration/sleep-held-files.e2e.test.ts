import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { existsSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { listInboxRows } from '../../src/lib/owner-inbox.js';
import { writeMemoryV2Mark } from '../../src/lib/memory-version.js';
import { updateSetupConfig } from '../../src/lib/setup-config.js';
import {
  CODE, JSON_FILE, NOTE, QUIET, bothChanged, cleanUp, cli, code, ctx, has, heldNames, json, keptTexts, noNetwork, note, quiet, read, remote, sync, syncLog, twoMacs, write, type Macs,
} from '../setup/two-macs.js';

/**
 * One sleep settles what two people changed, through the real command line on both memory versions
 * (criterion 2). The "agent" is a script that knows the packet and nothing else.
 */

beforeAll(() => noNetwork(true));
afterAll(() => noNetwork(false));
afterEach(cleanUp);

/** Notes are not merged by the sync, so the note is held as well. */
const HOLD_NOTES = { ...process.env, DREAMCONTEXT_BRAIN_AUTO_MERGE: '0', DREAMCONTEXT_BRAIN_MERGE_MODEL: 'off', GITHUB_TOKEN: 'e2e-dummy-token' };
/** The sleep commands themselves start no sync of their own: the test runs it, in the open. */
const NO_SYNC = { ...HOLD_NOTES, DREAMCONTEXT_BRAIN_SYNC: '0' };

/** What the packet tells an agent to do, done by a script: read each draft, join, settle. */
function agent(m: Macs, packet: string): void {
  const block = packet.slice(packet.indexOf('## Held files'));
  const files = [...block.matchAll(/^- `([a-f0-9]{12})` (\S+) \((\w+), (\d+) places?\) · draft `([^`]+)`/gm)].map((x) => ({ id: x[1]!, path: x[2]!, kind: x[3]!, draft: x[5]! }));
  expect(files.map((f) => f.path).sort()).toEqual([NOTE, JSON_FILE, CODE].sort());
  for (const f of files) {
    const shown = cli(m.b, ['brain', 'held', 'show', f.id], NO_SYNC);
    expect(shown.out).toContain('<<<<<<< mine');
    if (f.kind === 'code') {
      const team = cli(m.b, ['brain', 'held', 'settle', f.id, '--take', 'team', '--how', 'not plainly side by side'], NO_SYNC);
      expect(team.status, team.out).toBe(0);
      continue;
    }
    // Forgotten markers: refused with the reason, and the file stays held.
    const early = cli(m.b, ['brain', 'held', 'settle', f.id, '--draft', '--how', 'x'], NO_SYNC);
    expect(early.status).toBe(1);
    expect(early.out).toMatch(/marker/);
    const text = readFileSync(f.draft, 'utf-8');
    writeFileSync(f.draft, text.replace(/^<{7} mine\n([\s\S]*?)^\|{7}[\s\S]*?^={7}\n([\s\S]*?)^>{7} team\n/gm, (_all, mine: string, team: string) => (f.kind === 'json' ? mine : team + mine)));
    const done = cli(m.b, ['brain', 'held', 'settle', f.id, '--draft', '--how', 'kept what both added'], NO_SYNC);
    expect(done.status, done.out).toBe(0);
  }
}

describe.each([['V1', false], ['V2', true]] as const)('one sleep on memory %s', { timeout: 120_000 }, (_v, v2) => {
  it('the note, the JSON and the code file are settled from the packet alone, sent, received; one changelog entry, nobody asked', async () => {
    const m = await twoMacs();
    if (v2) { writeMemoryV2Mark(ctx(m.a), { by: 'test' }); await sync(m.a); await sync(m.b); }
    await bothChanged(m);
    const first = cli(m.b, ['sleep', 'sync-after'], HOLD_NOTES);
    expect(first.status, first.out).toBe(0);
    expect(heldNames(m.b), first.out).toEqual([NOTE, JSON_FILE, CODE].sort());
    expect(quiet(m.b)).toEqual(QUIET);
    // My code file was changed hours ago: `--take team` need not wait for the quiet hour.
    const old = new Date(Date.now() - 3 * 60 * 60_000);
    utimesSync(join(m.b, CODE), old, old);

    const start = cli(m.b, ['sleep', 'start'], NO_SYNC, 120_000);
    expect(start.status, start.out).toBe(0);
    expect(start.out).toContain('Held files: 3 to join');
    const packet = read(m.b, '_dream_context/tmp/sleep/packet.md');
    expect(packet).toContain('settle these FIRST');
    expect(packet).not.toMatch(/30 \(B\)|20 \(A\)/);
    agent(m, packet);
    expect(heldNames(m.b)).toEqual([]);

    const done = cli(m.b, ['sleep', 'done', 'joined the held files'], NO_SYNC, 120_000);
    expect(done.status, done.out).toBe(0);
    const log = JSON.parse(read(m.b, '_dream_context/core/CHANGELOG.json')) as { description: string }[];
    const named = log.filter((e) => e.description.includes(NOTE));
    expect(named).toHaveLength(1);
    for (const f of [JSON_FILE, CODE]) expect(named[0]!.description).toContain(f);

    const after = cli(m.b, ['sleep', 'sync-after'], HOLD_NOTES);
    expect(after.status, after.out).toBe(0);
    await sync(m.a);
    const both = '- The price is 20 (A).\n- The price is 30 (B).\n';
    expect(read(m.a, NOTE)).toContain(both);
    expect(read(m.a, NOTE)).toBe(read(m.b, NOTE));
    expect(remote(m, JSON_FILE)).toBe(json('30 (B)'));
    expect(read(m.b, CODE)).toBe(code('20 (A)'));
    const kept = keptTexts(m.b);
    for (const v of ['20 (A)', '30 (B)']) for (const t of [note(`- The price is ${v}.`), json(v), code(v)]) expect(kept).toContain(t);

    // Nobody was asked or told: no row, no alert record.
    expect(listInboxRows(m.b)).toEqual([]);
    const records = '_dream_context/state/records.jsonl';
    if (has(m.b, records)) expect(read(m.b, records)).not.toMatch(/"kind":"alert"/);
    expect(`${start.out}${done.out}`).not.toMatch(/dream-sync/);
  });

  it('nothing held: the packet and the lines of the sleep say nothing of it', async () => {
    const m = await twoMacs();
    if (v2) writeMemoryV2Mark(ctx(m.a), { by: 'test' });
    const start = cli(m.a, ['sleep', 'start'], NO_SYNC, 120_000);
    expect(start.status, start.out).toBe(0);
    expect(start.out).not.toMatch(/Held files/);
    expect(read(m.a, '_dream_context/tmp/sleep/packet.md')).not.toMatch(/Held files/);
    expect(existsSync(join(ctx(m.a), 'tmp/sleep/held'))).toBe(false);
  });
});

describe('the sync after a sleep, with a task service that never answers (criterion 20)', { timeout: 90_000 }, () => {
  it('ends at its limit; the brain sync before it went through and the log says where it stood', async () => {
    const m = await twoMacs();
    updateSetupConfig(m.b, { taskBackend: 'github', github: { owner: 'nobody', repo: 'nothing' } } as Parameters<typeof updateSetupConfig>[1]);
    write(m.b, 'src/after.ts', 'x\n');
    const hang = 'data:text/javascript,globalThis.fetch=()=>new%20Promise(()=>{setInterval(()=>{},1000)})';
    const t0 = Date.now();
    const r = cli(m.b, ['sleep', 'sync-after'], { ...HOLD_NOTES, NODE_OPTIONS: `--import=${hang}`, DREAMCONTEXT_SYNC_TOTAL_MS: '12000' }, 60_000);
    expect(r.signal ?? r.status, r.out).not.toBe(0);
    expect(Date.now() - t0).toBeLessThan(40_000);
    expect(remote(m, 'src/after.ts'), r.out).toBe('x\n');
    expect(syncLog(m.b)).toMatch(/sync-after: task sync started/);
    expect(syncLog(m.b)).not.toMatch(/sync-after: task sync finished/);
    expect(syncLog(m.b)).toMatch(/sleep sync-after.*(limit|ended)/i);
    expect(has(m.b, '_dream_context/state/.brain-merge/.lock')).toBe(false);
  });
});
