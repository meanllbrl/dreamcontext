/**
 * The thread store — an agent's channel as append-only, merge-tolerant markdown.
 *
 * The properties worth holding, each of which fails SILENTLY if it breaks:
 *   1. `id` string compare is time order (everything rests on this: sort,
 *      unread, and the pruned-watermark math all use `<` with no lookup).
 *   2. `readThread` never throws and stays correct through git conflict
 *      markers, duplicated ids and torn blocks — a conflicted thread must be
 *      readable BEFORE anyone resolves the file.
 *   3. Two processes appending concurrently lose at most a torn block, never
 *      the file.
 *   4. Unread is per machine, monotonic, excludes your own replies, and fails
 *      toward OVER-notifying in all three pruned-watermark branches (R3).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  allThreadUnread,
  appendThreadEntry,
  listThreadRuns,
  markThreadRead,
  newThreadEntryId,
  pruneThreads,
  readThread,
  readThreadRun,
  threadDateStamp,
  threadDayPath,
  threadSlugDir,
  threadUnread,
  threadWatermarkPath,
} from '../../src/lib/automations/threads.js';
import { createAutomation } from '../../src/lib/automations/store.js';
import {
  AutomationError, THREAD_DAY_MAX_ENTRIES, THREAD_ENTRY_MARKER,
  THREAD_SUMMARY_MAX_ROWS, THREAD_TEXT_MAX_CHARS,
} from '../../src/lib/automations/types.js';
import { fileURLToPath } from 'node:url';

let projectRoot: string;
let contextRoot: string;
let home: string;

const RUN = '2026-09-20T09:00:00.000Z';

beforeEach(() => {
  projectRoot = mkdtempSync(join(tmpdir(), 'dc-threads-'));
  contextRoot = join(projectRoot, '_dream_context');
  home = join(projectRoot, 'home');
  mkdirSync(join(contextRoot, 'automations'), { recursive: true });
  mkdirSync(home, { recursive: true });
});

afterEach(() => {
  rmSync(projectRoot, { recursive: true, force: true });
});

function post(text: string, over: Partial<Parameters<typeof appendThreadEntry>[2]> = {}) {
  return appendThreadEntry(contextRoot, 'digest', { runId: RUN, kind: 'agent', text, via: 'cli', ...over });
}

describe('newThreadEntryId — string compare IS time order', () => {
  it('an earlier timestamp always sorts before a later one (property, 1000 samples)', () => {
    // The whole store rests on this: sort, unread and the pruned-watermark
    // branches all use `<` on raw ids with no entry lookup.
    for (let i = 0; i < 1000; i++) {
      const t1 = Math.floor(Math.random() * 4_000_000_000_000);
      const t2 = t1 + 1 + Math.floor(Math.random() * 1_000_000);
      expect(newThreadEntryId(t1) < newThreadEntryId(t2)).toBe(true);
    }
  });

  it('keeps a fixed-width prefix, so `<` cannot be thrown off by length', () => {
    expect(newThreadEntryId(0).split('_')[0]).toHaveLength(9);
    expect(newThreadEntryId(Date.now()).split('_')[0]).toHaveLength(9);
    // Year ~5000, the documented ceiling.
    expect(newThreadEntryId(95_617_584_000_000).split('_')[0]).toHaveLength(9);
  });

  it('two ids in the SAME millisecond are still distinct', () => {
    const ids = new Set(Array.from({ length: 200 }, () => newThreadEntryId(1_700_000_000_000)));
    expect(ids.size).toBe(200);
  });
});

describe('append and read', () => {
  it('round-trips an entry and writes a human-readable day file', () => {
    const e = post('3 insights synced.', { files: ['automations/output/digest/2026-09-20.md'] });
    const raw = readFileSync(threadDayPath(contextRoot, 'digest'), 'utf-8');
    expect(raw).toContain('slug: digest');
    expect(raw).toContain(THREAD_ENTRY_MARKER);
    const read = readThread(contextRoot, 'digest');
    expect(read).toHaveLength(1);
    expect(read[0]).toEqual(e);
    expect(read[0].files).toEqual(['automations/output/digest/2026-09-20.md']);
  });

  it('orders by id across several day files, not by the order they are read', () => {
    post('day one', { now: new Date('2026-09-18T10:00:00') });
    post('day three', { now: new Date('2026-09-20T10:00:00') });
    post('day two', { now: new Date('2026-09-19T10:00:00') });
    expect(readThread(contextRoot, 'digest').map((e) => e.text)).toEqual(['day one', 'day two', 'day three']);
  });

  it('honours limit, sinceId and runId', () => {
    const a = post('one');
    post('two');
    appendThreadEntry(contextRoot, 'digest', { runId: 'other-run', kind: 'agent', text: 'elsewhere', via: 'cli' });
    expect(readThread(contextRoot, 'digest', { limit: 1 }).map((e) => e.text)).toEqual(['elsewhere']);
    expect(readThread(contextRoot, 'digest', { sinceId: a.id }).map((e) => e.text)).toEqual(['two', 'elsewhere']);
    expect(readThreadRun(contextRoot, 'digest', RUN).map((e) => e.text)).toEqual(['one', 'two']);
  });

  it('refuses a text over the ceiling, never cuts it, and strips NULs — this string lands in a synced file', () => {
    expect(() => post('x'.repeat(THREAD_TEXT_MAX_CHARS + 1))).toThrow(/Nothing was saved/);
    const e = post(`${'x'.repeat(5000)}\0\0`);
    expect(e.text).toHaveLength(5000);
    expect(e.text).not.toContain('\0');
  });

  it('keeps the owner\'s own words whole: a 20 minute voice note is no summary', () => {
    const words = 'şöyle "bir" cümle\n'.repeat(1200);
    const e = appendThreadEntry(contextRoot, 'digest', { runId: RUN, kind: 'user', text: words, via: 'dashboard' });
    expect(words.length).toBeGreaterThan(20_000);
    expect(e.text).toBe(words);
    expect(readThread(contextRoot, 'digest').at(-1)?.text).toBe(words);
  });

  it('refuses a file path outside the brain, and writes NOTHING', () => {
    expect(() => post('x', { files: ['/etc/passwd'] })).toThrow(AutomationError);
    expect(() => post('x', { files: ['../../../etc/passwd'] })).toThrow(AutomationError);
    expect(readThread(contextRoot, 'digest')).toHaveLength(0);
  });

  /**
   * D13(a) — the SYMLINK half of files[] containment.
   *
   * `isContainedBrainRel` is lexical and pure by design, because a run posts
   * the document it is still writing. That leaves the hole these cover: a link
   * that is lexically inside the brain and really is not. Both directions are
   * needed — `lstat` on the leaf misses a symlinked PARENT, and a realpath
   * check alone would accept a leaf link whose target happens to be inside.
   *
   * Defence in depth, not the control: a teammate's synced entry never passes
   * through `appendThreadEntry`, so the serving side carries that load. This
   * refuses a local run's bad path loudly, where the error can still name it.
   */
  it('D6: refuses a files[] path that IS a symlink out of the brain', () => {
    const secret = join(projectRoot, 'outside-secret.txt');
    writeFileSync(secret, 'token', 'utf-8');
    symlinkSync(secret, join(contextRoot, 'leaked.md'));

    expect(() => post('x', { files: ['leaked.md'] })).toThrow(/resolves outside the brain/i);
    expect(readThread(contextRoot, 'digest')).toHaveLength(0);
  });

  it('D6: refuses a files[] path under a SYMLINKED DIRECTORY that leaves the brain', () => {
    const outsideDir = join(projectRoot, 'outside-dir');
    mkdirSync(outsideDir, { recursive: true });
    writeFileSync(join(outsideDir, 'notes.md'), 'token', 'utf-8');
    // The leaf is a perfectly ordinary file; only its PARENT is the link, which
    // is exactly the case an lstat on the leaf would wave through.
    symlinkSync(outsideDir, join(contextRoot, 'linked'));

    expect(() => post('x', { files: ['linked/notes.md'] })).toThrow(/resolves outside the brain/i);
    expect(readThread(contextRoot, 'digest')).toHaveLength(0);
  });

  it('D6: refuses a symlink even when its target is INSIDE the brain', () => {
    // This is the case the realpath check alone cannot see, and the reason
    // `lstat` is not redundant with it: the link resolves to a contained path,
    // so containment is satisfied and the entry would be accepted. A `files[]`
    // path is a document the run WROTE; a link is not one, and the same line
    // is taken by `isReadablePatternFile` over the same shared-vault threat.
    mkdirSync(join(contextRoot, 'automations', 'output', 'digest'), { recursive: true });
    const real = join(contextRoot, 'automations', 'output', 'digest', '2026-09-20.md');
    writeFileSync(real, '# real', 'utf-8');
    symlinkSync(real, join(contextRoot, 'shortcut.md'));

    expect(() => post('x', { files: ['shortcut.md'] })).toThrow(/resolves outside the brain/i);
    expect(readThread(contextRoot, 'digest')).toHaveLength(0);
  });

  it('D6: still accepts a real file inside the brain, and one not written yet', () => {
    mkdirSync(join(contextRoot, 'automations', 'output', 'digest'), { recursive: true });
    const real = join(contextRoot, 'automations', 'output', 'digest', '2026-09-20.md');
    writeFileSync(real, '# real', 'utf-8');

    const e = post('x', {
      files: [
        'automations/output/digest/2026-09-20.md',
        // A run attaches the document it is mid-write on; a path that does not
        // exist yet must stay legal or the preamble's own contract breaks.
        'automations/output/digest/not-written-yet.md',
      ],
    });
    expect(e.files).toEqual([
      'automations/output/digest/2026-09-20.md',
      'automations/output/digest/not-written-yet.md',
    ]);
  });

  it('refuses an unsafe slug rather than joining it into a path', () => {
    expect(() => appendThreadEntry(contextRoot, '../escape', { runId: RUN, kind: 'agent', text: 'x', via: 'cli' }))
      .toThrow(AutomationError);
    expect(() => threadSlugDir(contextRoot, '../escape')).toThrow(AutomationError);
  });

  it('refuses an entry with no run to belong to', () => {
    expect(() => appendThreadEntry(contextRoot, 'digest', { runId: '  ', kind: 'agent', text: 'x', via: 'cli' }))
      .toThrow(AutomationError);
  });

  it('REFUSES past the per-day cap rather than dropping silently', () => {
    // A post the agent believes it made is worse than one it knows it could not.
    const day = new Date('2026-09-20T10:00:00');
    for (let i = 0; i < THREAD_DAY_MAX_ENTRIES; i++) post(`e${i}`, { now: day });
    expect(() => post('one too many', { now: day })).toThrow(/refusing to append/i);
    // …and tomorrow is a different file, so the cap bounds a FILE, not a thread.
    expect(() => post('next day', { now: new Date('2026-09-21T10:00:00') })).not.toThrow();
  });
});

describe('readThread is TOTAL', () => {
  it('reads a file carrying git conflict markers and a duplicated entry id', () => {
    post('kept');
    const path = threadDayPath(contextRoot, 'digest');
    const dup = readFileSync(path, 'utf-8').split(THREAD_ENTRY_MARKER)[1];
    writeFileSync(path, [
      readFileSync(path, 'utf-8'),
      '<<<<<<< HEAD',
      `${THREAD_ENTRY_MARKER}${dup}`,
      '=======',
      `${THREAD_ENTRY_MARKER}${dup}`,
      '>>>>>>> theirs',
      '',
    ].join('\n'), 'utf-8');

    const read = readThread(contextRoot, 'digest');
    expect(read).toHaveLength(1);
    expect(read[0].text).toBe('kept');
  });

  it('skips a torn block and RESYNCS on the next marker instead of swallowing it', () => {
    post('before');
    post('after');
    const path = threadDayPath(contextRoot, 'digest');
    const raw = readFileSync(path, 'utf-8');
    // Cut the first block's closing fence — exactly what a torn interleave does.
    const torn = raw.replace('```\n\n<!-- dc-thread-entry -->', '\n<!-- dc-thread-entry -->');
    writeFileSync(path, torn, 'utf-8');
    const read = readThread(contextRoot, 'digest');
    expect(read.map((e) => e.text)).toEqual(['after']);
  });

  it('never throws on a missing dir, garbage, or an entry missing required fields', () => {
    expect(readThread(contextRoot, 'never-existed')).toEqual([]);
    expect(readThread(contextRoot, '../escape')).toEqual([]);
    const dir = threadSlugDir(contextRoot, 'digest');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, '2026-09-20.md'), [
      '---', 'slug: digest', '---', '',
      THREAD_ENTRY_MARKER, '```json', '{not json at all', '```', '',
      THREAD_ENTRY_MARKER, '```json', '{"id":"x"}', '```', '',
      THREAD_ENTRY_MARKER, '```json', `{"id":"000000001_aaaaaa","runId":"${RUN}","kind":"agent","at":"2026-09-20T09:00:00.000Z","text":"survives","via":"cli"}`, '```', '',
    ].join('\n'), 'utf-8');
    expect(readThread(contextRoot, 'digest').map((e) => e.text)).toEqual(['survives']);
  });

  it('ignores files that are not day files', () => {
    const dir = threadSlugDir(contextRoot, 'digest');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'README.md'), `${THREAD_ENTRY_MARKER}\n\`\`\`json\n{"id":"zzz","runId":"r","kind":"agent","at":"x","text":"nope","via":"cli"}\n\`\`\`\n`, 'utf-8');
    expect(readThread(contextRoot, 'digest')).toEqual([]);
  });
});

describe('concurrent appends from two processes', () => {
  it('two children appending 200 entries each lose at most a torn block, never the file', () => {
    // The honest claim about `appendFileSync` + O_APPEND: a torn interleave is
    // possible, and the marker resync bounds its cost to one skipped entry.
    const script = join(projectRoot, 'appender.mjs');
    const threadsMod = fileURLToPath(new URL('../../src/lib/automations/threads.ts', import.meta.url));
    writeFileSync(script, `
      const { appendThreadEntry } = await import(${JSON.stringify(threadsMod)});
      const [ctx, tag] = process.argv.slice(2);
      for (let i = 0; i < 200; i++) {
        appendThreadEntry(ctx, 'digest', { runId: ${JSON.stringify(RUN)}, kind: 'agent', text: tag + i, via: 'cli' });
      }
    `, 'utf-8');

    const run = (tag: string) => execFileSync('npx', ['tsx', script, contextRoot, tag], { cwd: process.cwd(), stdio: 'ignore' });
    const a = new Promise<void>((res) => { run('a'); res(); });
    const b = new Promise<void>((res) => { run('b'); res(); });
    return Promise.all([a, b]).then(() => {
      const read = readThread(contextRoot, 'digest');
      expect(new Set(read.map((e) => e.id)).size).toBeGreaterThanOrEqual(399);
      expect(read.length).toBe(new Set(read.map((e) => e.id)).size);
    });
  }, 120_000);
});

describe('listThreadRuns', () => {
  it('groups by run, newest first, with the root and the terminal status', () => {
    const older = '2026-09-19T09:00:00.000Z';
    appendThreadEntry(contextRoot, 'digest', { runId: older, kind: 'system', event: 'started', text: 'Run started.', via: 'runner' });
    appendThreadEntry(contextRoot, 'digest', { runId: older, kind: 'system', event: 'ok', text: 'Done.', via: 'runner' });
    appendThreadEntry(contextRoot, 'digest', { runId: RUN, kind: 'system', event: 'started', text: 'Run started.', via: 'runner' });
    post('WAU is down 4%.');

    const runs = listThreadRuns(contextRoot, 'digest');
    expect(runs.map((r) => r.runId)).toEqual([RUN, older]);
    expect(runs[0].status).toBeNull();          // still going
    expect(runs[0].entryCount).toBe(2);
    expect(runs[0].lastEntry?.text).toBe('WAU is down 4%.');
    expect(runs[1].status).toBe('ok');
    expect(runs[1].startedAt).not.toBeNull();
  });
});

describe('unread', () => {
  it('counts everything when nothing has been read, and excludes your own replies', () => {
    post('one');
    post('two');
    appendThreadEntry(contextRoot, 'digest', { runId: RUN, kind: 'user', text: 'my reply', via: 'dashboard' });
    // You do not badge yourself.
    expect(threadUnread(contextRoot, 'digest', home).count).toBe(2);
  });

  it('counts only what is newer than the watermark', () => {
    const first = post('one');
    post('two');
    markThreadRead(contextRoot, 'digest', first.id, home);
    expect(threadUnread(contextRoot, 'digest', home).count).toBe(1);
  });

  it('is MONOTONIC — an older id never rewinds the mark', () => {
    const first = post('one');
    const second = post('two');
    markThreadRead(contextRoot, 'digest', second.id, home);
    markThreadRead(contextRoot, 'digest', first.id, home);
    expect(threadUnread(contextRoot, 'digest', home).count).toBe(0);
  });

  it('R3: a watermark BELOW every survivor ⇒ everything unread (over-notify)', () => {
    // The laptop that was away four months: the pruned past was read, the
    // survivors are newer.
    post('survivor one');
    post('survivor two');
    markThreadRead(contextRoot, 'digest', newThreadEntryId(1_000_000_000_000), home);
    expect(threadUnread(contextRoot, 'digest', home).count).toBe(2);
  });

  it('R3: a watermark ABOVE every survivor ⇒ nothing unread', () => {
    post('one');
    markThreadRead(contextRoot, 'digest', newThreadEntryId(Date.now() + 86_400_000), home);
    expect(threadUnread(contextRoot, 'digest', home).count).toBe(0);
  });

  it('R3: a CORRUPT watermark file reads as absent ⇒ everything unread', () => {
    post('one');
    const path = threadWatermarkPath(home);
    mkdirSync(join(home, '.dreamcontext'), { recursive: true });
    writeFileSync(path, '{ this is not json', 'utf-8');
    expect(threadUnread(contextRoot, 'digest', home).count).toBe(1);
  });

  it('the watermark file is machine-local and mode 0600', () => {
    const e = post('one');
    markThreadRead(contextRoot, 'digest', e.id, home);
    const path = threadWatermarkPath(home);
    expect(existsSync(path)).toBe(true);
    expect(readFileSync(path, 'utf-8')).toContain(e.id);
    // Never inside the brain — a synced watermark makes another machine wrong.
    expect(path.startsWith(contextRoot)).toBe(false);
  });

  it('allThreadUnread reports per slug and omits the quiet ones', () => {
    createAutomation(contextRoot, { slug: 'digest', title: 'D', days: 'daily', at: '09:00', prompt: 'x' });
    createAutomation(contextRoot, { slug: 'quiet', title: 'Q', days: 'daily', at: '09:00', prompt: 'x' });
    post('one');
    post('two');
    expect(allThreadUnread(contextRoot, home)).toEqual({ digest: 2 });
  });
});

describe('pruneThreads', () => {
  it('removes day files past the retention window and keeps the rest', () => {
    post('old', { now: new Date(Date.now() - 100 * 24 * 60 * 60 * 1000) });
    post('recent', { now: new Date() });
    expect(readdirSync(threadSlugDir(contextRoot, 'digest'))).toHaveLength(2);
    expect(pruneThreads(contextRoot, 'digest', 90)).toBe(1);
    expect(readThread(contextRoot, 'digest').map((e) => e.text)).toEqual(['recent']);
  });

  it('is total on a slug that has no thread at all', () => {
    expect(pruneThreads(contextRoot, 'never-existed', 90)).toBe(0);
    expect(pruneThreads(contextRoot, '../escape', 90)).toBe(0);
  });
});

describe('threadDateStamp', () => {
  it('is LOCAL, so an 18:00 run does not land in tomorrow', () => {
    expect(threadDateStamp(new Date(2026, 8, 20, 18, 0, 0))).toBe('2026-09-20');
  });
});

describe('newThreadEntryId — the two properties the store depends on', () => {
  it('entries issued in the SAME millisecond stay in issue order', () => {
    // A random tie-break put a run's `system:started` after its own first post.
    const ms = 1_700_000_000_000;
    const ids = Array.from({ length: 50 }, () => newThreadEntryId(ms));
    expect([...ids].sort()).toEqual(ids);
  });

  it('an EXPLICIT earlier timestamp is honoured, never clamped forward', () => {
    // A catch-up write answers for an earlier fire; rewriting its time would
    // sort it into the wrong day and push a read watermark past unseen entries.
    newThreadEntryId(2_000_000_000_000);
    expect(newThreadEntryId(1_000_000_000_000) < newThreadEntryId(2_000_000_000_000)).toBe(true);
  });
});

describe('summary rows — figures that moved, not a second body', () => {
  it('round-trips through the day file', () => {
    post('WAU is down 4%.', { summary: [{ key: 'WAU', value: '12,400 (-4%)' }, { key: 'Signups', value: '318' }] });
    const [e] = readThread(contextRoot, 'digest');
    expect(e.summary).toEqual([{ key: 'WAU', value: '12,400 (-4%)' }, { key: 'Signups', value: '318' }]);
  });

  it('is ABSENT rather than empty when nothing was posted', () => {
    // An empty block would render a heading over nothing.
    const e = post('no figures', { summary: [] });
    expect(e.summary).toBeUndefined();
    expect(readThread(contextRoot, 'digest')[0].summary).toBeUndefined();
  });

  it('REFUSES a 7th row rather than truncating to 6', () => {
    const rows = Array.from({ length: THREAD_SUMMARY_MAX_ROWS + 1 }, (_, i) => ({ key: `k${i}`, value: `${i}` }));
    expect(() => post('x', { summary: rows })).toThrow(/at most 6 rows/i);
    expect(readThread(contextRoot, 'digest')).toHaveLength(0);
  });

  it('refuses an over-long key or value, and a row missing either half', () => {
    expect(() => post('x', { summary: [{ key: 'k'.repeat(41), value: '1' }] })).toThrow(/at most 40 characters/i);
    expect(() => post('x', { summary: [{ key: 'k', value: 'v'.repeat(121) }] })).toThrow(/at most 120 characters/i);
    expect(() => post('x', { summary: [{ key: '  ', value: '1' }] })).toThrow(/needs both a key and a value/i);
    expect(() => post('x', { summary: [{ key: 'k', value: '   ' }] })).toThrow(/needs both a key and a value/i);
    expect(readThread(contextRoot, 'digest')).toHaveLength(0);
  });

  it('READ BACK is capped too — a hand-edited or teammate-synced entry cannot exceed the caps', () => {
    // The writer is not the only way an entry reaches this file: a shared
    // slug's thread is teammate-writable and a day file can be hand-edited.
    post('seed');
    const day = threadDayPath(contextRoot, 'digest', new Date());
    const planted = {
      id: '0zzzzzzzz_planted', runId: RUN, kind: 'agent', at: new Date().toISOString(),
      text: 'planted', via: 'cli',
      summary: [
        ...Array.from({ length: 9 }, (_, i) => ({ key: `k${i}`, value: `${i}` })),
        { key: 'x'.repeat(200), value: 'y'.repeat(400) },
      ],
    };
    appendFileSync(day, `${THREAD_ENTRY_MARKER}\n\`\`\`json\n${JSON.stringify(planted)}\n\`\`\`\n\n`, 'utf-8');

    const e = readThread(contextRoot, 'digest').find((x) => x.id === '0zzzzzzzz_planted')!;
    expect(e.summary).toHaveLength(THREAD_SUMMARY_MAX_ROWS);
    for (const row of e.summary!) {
      expect(row.key.length).toBeLessThanOrEqual(40);
      expect(row.value.length).toBeLessThanOrEqual(120);
    }
  });

  it('a malformed summary degrades to absent — readThread stays total', () => {
    post('seed');
    const day = threadDayPath(contextRoot, 'digest', new Date());
    const planted = {
      id: '0zzzzzzzz_broken', runId: RUN, kind: 'agent', at: new Date().toISOString(),
      text: 'broken', via: 'cli', summary: ['not an object', 7, { key: 'k' }, null],
    };
    appendFileSync(day, `${THREAD_ENTRY_MARKER}\n\`\`\`json\n${JSON.stringify(planted)}\n\`\`\`\n\n`, 'utf-8');

    const e = readThread(contextRoot, 'digest').find((x) => x.id === '0zzzzzzzz_broken');
    expect(e).toBeDefined();
    expect(e!.summary).toBeUndefined();
  });
});

describe('the reconciliation id override', () => {
  /**
   * R2'-e — two processes closing the same orphaned reply write byte-identical
   * ids, so `readThread`'s dedupe collapses them with no lock and no
   * cross-process coordination.
   */
  it('accepts a derived <userEntryId>~r id and DEDUPES a second identical write', () => {
    const user = appendThreadEntry(contextRoot, 'digest', { runId: RUN, kind: 'user', text: 'ping', via: 'dashboard' });
    const derived = `${user.id}~r`;

    for (let i = 0; i < 2; i++) {
      appendThreadEntry(contextRoot, 'digest', {
        runId: RUN, kind: 'system', event: 'replied', via: 'runner', id: derived,
        text: 'Outcome unknown — the server restarted during this reply.',
      });
    }

    const entries = readThread(contextRoot, 'digest');
    expect(entries.filter((e) => e.id === derived)).toHaveLength(1);
    // …and it sorts immediately AFTER the entry it closes: `~` is above every
    // base36 and nanoid character, and below any later timestamp prefix.
    expect(entries.map((e) => e.id)).toEqual([user.id, derived]);
  });

  it('refuses any other caller-supplied id — the sort key is not negotiable', () => {
    for (const bad of ['whatever', 'aaa~r', '000000000_abcdef', `${'0'.repeat(9)}_abcdef~x`, '../escape~r']) {
      expect(() => post('x', { id: bad })).toThrow(/Refusing a caller-supplied entry id/i);
    }
    expect(readThread(contextRoot, 'digest')).toHaveLength(0);
  });

  it('mints its own id when none is supplied — post and the runner never pass one', () => {
    const e = post('x');
    expect(e.id).toMatch(/^[0-9a-z]{9}_[A-Za-z0-9_-]{6}$/);
  });
});

// ─── Threads posts (plan threads C1) ─────────────────────────────────────────

describe('posts — a second base folder in the same format (C1)', () => {
  const NOW = new Date('2026-12-01T10:00:00.000Z');

  it('a new post lives in automations/posts/<author>/, its id the ISO stamp, its first entry the post fields', async () => {
    const { appendPostEntry, postsDir, readPostRecord } = await import('../../src/lib/automations/threads.js');
    const e = appendPostEntry(contextRoot, '_super', {
      title: 'Release 1.2 shipped', text: 'Notes attached.', priority: 'priority', postKind: 'announcement', channel: 'engineering', now: NOW, home,
    });
    expect(e.runId).toBe(NOW.toISOString());
    expect(e).toMatchObject({ kind: 'agent', title: 'Release 1.2 shipped', priority: 'priority', postKind: 'announcement', channel: 'engineering', via: 'super' });
    expect(readdirSync(join(postsDir(contextRoot), '_super')).length).toBe(1);
    const record = readPostRecord(contextRoot, '_super', e.runId, home);
    expect(record).toHaveLength(1);
    expect(record[0]).toMatchObject({ title: 'Release 1.2 shipped', channel: 'engineering', postKind: 'announcement' });
  });

  it('listThreadRuns never sees a post', async () => {
    const { appendPostEntry } = await import('../../src/lib/automations/threads.js');
    appendPostEntry(contextRoot, 'digest', { title: 'A member post', text: 'x', now: NOW, home });
    expect(listThreadRuns(contextRoot, 'digest')).toEqual([]);
    expect(readThread(contextRoot, 'digest')).toEqual([]);
  });

  it('refuses a body over the ceiling, a long title, an unsafe author, no title', async () => {
    const { appendPostEntry } = await import('../../src/lib/automations/threads.js');
    expect(() => appendPostEntry(contextRoot, '_super', { title: 'T', text: 'x'.repeat(THREAD_TEXT_MAX_CHARS + 1), home })).toThrow(/attach the long part with --file/);
    expect(() => appendPostEntry(contextRoot, '_super', { title: 'x'.repeat(141), text: 'b', home })).toThrow(/at most 140/);
    expect(() => appendPostEntry(contextRoot, '../evil', { title: 'T', text: 'b', home })).toThrow(/Invalid post author/);
    expect(() => appendPostEntry(contextRoot, 'Bad_Slug', { title: 'T', text: 'b', home })).toThrow(/Invalid post author/);
    expect(() => appendPostEntry(contextRoot, '_super', { text: 'no title', home })).toThrow(/needs a title/);
    expect(() => appendPostEntry(contextRoot, '_super', { title: 'T', text: 'b', files: ['/etc/passwd'], home })).toThrow(/outside the brain/);
    expect(existsSync(join(contextRoot, 'automations', 'posts', '_super'))).toBe(false);
  });

  it('a title is kept as one plain line', async () => {
    const { appendPostEntry } = await import('../../src/lib/automations/threads.js');
    const e = appendPostEntry(contextRoot, '_super', { title: '  Line one\n\tline two  ', text: '', now: NOW, home });
    expect(e.title).toBe('Line one line two');
  });

  it('appends the owner\'s user entry (with hand-offs) and a system hand-off line to an existing post', async () => {
    const { appendPostEntry, readPostRecord } = await import('../../src/lib/automations/threads.js');
    const post = appendPostEntry(contextRoot, '_super', { title: 'Weekly report', text: 'body', now: NOW, home });
    const later = new Date(NOW.getTime() + 60_000);
    appendPostEntry(contextRoot, '_super', {
      postId: post.runId, role: 'user', text: 'Please look', now: later, home,
      handoffs: [{ id: 'h1', target: 'member:Acme Labs/quill-bot', intent: 'job' }],
    });
    appendPostEntry(contextRoot, '_super', { postId: post.runId, role: 'system', event: 'queued', handoff: 'h1', text: 'Handed to Writer as a job', now: later, home });
    const record = readPostRecord(contextRoot, '_super', post.runId, home);
    expect(record.map((e) => e.kind)).toEqual(['agent', 'user', 'system']);
    expect(record[1].handoffs).toEqual([{ id: 'h1', target: 'member:Acme Labs/quill-bot', intent: 'job' }]);
    expect(record[2]).toMatchObject({ event: 'queued', handoff: 'h1', text: 'Handed to Writer as a job' });
    // Post fields ride the first entry only; a missing post is refused.
    expect(() => appendPostEntry(contextRoot, '_super', { postId: post.runId, role: 'user', text: 'x', title: 'No', home })).toThrow(/first entry only/);
    expect(() => appendPostEntry(contextRoot, '_super', { postId: '2020-01-01T00:00:00.000Z', role: 'user', text: 'x', home })).toThrow(/No post/);
    expect(() => appendPostEntry(contextRoot, '_super', { postId: post.runId, role: 'system', event: 'started' as never, text: 'x', home })).toThrow(/hand-off event/);
  });

  it('a reply post carries replyTo and needs no title', async () => {
    const { appendPostEntry } = await import('../../src/lib/automations/threads.js');
    const ref = 'Acme Labs:_super:2026-12-01T10:00:00.000Z';
    const e = appendPostEntry(contextRoot, 'quill-bot', { replyTo: ref, text: 'Done.', handoff: 'h1', now: NOW, home });
    expect(e).toMatchObject({ replyTo: ref, handoff: 'h1' });
    expect(e.title).toBeUndefined();
    expect(() => appendPostEntry(contextRoot, 'quill-bot', { replyTo: 'not a ref', text: 'x', home })).toThrow(/Invalid post ref/);
  });

  it('two posts by one author in the same millisecond get distinct ids', async () => {
    const { appendPostEntry } = await import('../../src/lib/automations/threads.js');
    const a = appendPostEntry(contextRoot, '_super', { title: 'A', text: '', now: NOW, home });
    const b = appendPostEntry(contextRoot, '_super', { title: 'B', text: '', now: NOW, home });
    expect(a.runId).not.toBe(b.runId);
  });

  it('the owner\'s text can sit under a legacy run post as an overlay record', async () => {
    const { appendPostEntry, readPostRecord } = await import('../../src/lib/automations/threads.js');
    post('run said this');
    const u = appendPostEntry(contextRoot, 'digest', { postId: RUN, role: 'user', text: 'thanks', home });
    expect(u.runId).toBe(RUN);
    expect(readPostRecord(contextRoot, 'digest', RUN, home)).toHaveLength(1);
    // …but the author cannot open a post under a run id that way.
    expect(() => appendPostEntry(contextRoot, 'digest', { postId: RUN, role: 'agent', text: 'x', home })).toThrow(/No post/);
  });

  it('the first post writes the never-sync ignore entry into both governing files, with no automations block', async () => {
    const { appendPostEntry } = await import('../../src/lib/automations/threads.js');
    appendPostEntry(contextRoot, '_super', { title: 'T', text: '', home });
    expect(readFileSync(join(contextRoot, '.gitignore'), 'utf-8')).toContain('automations/posts/*/*');
    expect(readFileSync(join(projectRoot, '.gitignore'), 'utf-8')).toContain('_dream_context/automations/posts/*/*');
    expect(readFileSync(join(contextRoot, '.gitignore'), 'utf-8')).not.toContain('automations/*.md');
  });

  it('pruneThreads applies the retention rule to posts too', async () => {
    const { appendPostEntry, postsDir } = await import('../../src/lib/automations/threads.js');
    const old = new Date(Date.now() - 120 * 24 * 60 * 60 * 1000);
    appendPostEntry(contextRoot, '_super', { title: 'Old', text: '', now: old, home });
    appendPostEntry(contextRoot, '_super', { title: 'New', text: '', home });
    expect(readdirSync(join(postsDir(contextRoot), '_super'))).toHaveLength(2);
    expect(pruneThreads(contextRoot, 'digest')).toBe(1);
    expect(readdirSync(join(postsDir(contextRoot), '_super'))).toHaveLength(1);
  });
});

describe('post fields on a run post and on read-back (C1, C3)', () => {
  it('automations post carries --title --kind --channel on an agent entry', () => {
    const e = post('Body', { title: 'Daily digest', postKind: 'routine', channel: 'engineering' });
    expect(readThread(contextRoot, 'digest')[0]).toMatchObject({ id: e.id, title: 'Daily digest', postKind: 'routine', channel: 'engineering' });
    expect(() => post('x', { title: 'x'.repeat(141) })).toThrow(/at most 140/);
    expect(() => post('x', { postKind: 'gossip' as never })).toThrow(/Unknown post kind/);
    expect(() => appendThreadEntry(contextRoot, 'digest', { runId: RUN, kind: 'user', text: 'x', via: 'dashboard', title: 'No' })).toThrow(/Only an agent entry/);
  });

  it('drops malformed post fields from a hand-edited entry instead of throwing', () => {
    const dir = threadSlugDir(contextRoot, 'digest');
    mkdirSync(dir, { recursive: true });
    const raw = {
      id: newThreadEntryId(), runId: RUN, kind: 'user', at: new Date().toISOString(), text: 'x', via: 'dashboard',
      title: 'ok\u0007title', priority: 'urgent', postKind: 'gossip', channel: '../x', replyTo: 'nope',
      handoffs: [{ id: 'h1', target: 'super:Acme Labs', intent: 'job' }, { id: 'h2', target: 'rm -rf', intent: 'job' }, { id: 'h3', target: 'global:scout', intent: 'shout' }],
    };
    writeFileSync(join(dir, `${threadDateStamp()}.md`), `${THREAD_ENTRY_MARKER}\n\`\`\`json\n${JSON.stringify(raw)}\n\`\`\`\n`);
    const [e] = readThread(contextRoot, 'digest');
    expect(e.title).toBe('ok title');
    expect(e.priority).toBeUndefined();
    expect(e.postKind).toBeUndefined();
    expect(e.channel).toBeUndefined();
    expect(e.replyTo).toBeUndefined();
    expect(e.handoffs).toEqual([{ id: 'h1', target: 'super:Acme Labs', intent: 'job' }]);
  });
});

describe('threadEntryContentHash covers a run post\'s fields (C1)', () => {
  it('unchanged for an entry with no post fields; title, postKind and channel each change it', async () => {
    const { threadEntryContentHash } = await import('../../src/lib/automations/threads.js');
    const { createHash } = await import('node:crypto');
    const base = { text: 'Body', files: ['notes/a.md'] };
    const legacy = createHash('sha256').update(JSON.stringify({ text: 'Body', files: ['notes/a.md'], summary: [] })).digest('hex');
    expect(threadEntryContentHash(base)).toBe(legacy);
    const withTitle = threadEntryContentHash({ ...base, title: 'Digest' });
    expect(withTitle).not.toBe(legacy);
    expect(threadEntryContentHash({ ...base, title: 'Digest', postKind: 'routine' })).not.toBe(withTitle);
    expect(threadEntryContentHash({ ...base, title: 'Digest', channel: 'engineering' })).not.toBe(withTitle);
    expect(threadEntryContentHash({ ...base, title: 'Other' })).not.toBe(withTitle);
  });

  it('a run post\'s stamp is computed over its title too, and read-back hashes the same', () => {
    let hashed = '';
    const e = post('Body', { title: 'Digest', channel: 'engineering', runStamp: (_id, h) => { hashed = h; return 'f'.repeat(64); } });
    expect(e.stamp).toBe('f'.repeat(64));
    return import('../../src/lib/automations/threads.js').then(({ threadEntryContentHash }) => {
      const [back] = readThread(contextRoot, 'digest');
      expect(threadEntryContentHash(back)).toBe(hashed);
      expect(threadEntryContentHash({ text: 'Body' })).not.toBe(hashed);
    });
  });
});

