import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { prepareHeld, settleHeld } from '../../src/lib/git-sync/held-settle.js';
import { remoteHas, unsent } from '../../src/lib/git-sync/git.js';
import type { Unsent } from '../../src/lib/git-sync/git.js';
import { scrubCommitRange } from '../../src/lib/git-sync/scrub.js';
import { runBrainSync } from '../../src/lib/git-sync/sync-engine.js';
import { CODE, JSON_FILE, NOTE, bothChanged, cleanUp, code, ctx, git, held, heldNames, json, noNetwork, note, read, remote, sync, syncLog, temp, twoMacs, write, type Macs } from '../setup/two-macs.js';

/** A push is judged by every version its commits carry, not by how the files look at the end. */

beforeAll(() => noNetwork(true));
afterAll(() => noNetwork(false));
afterEach(cleanUp);

const TOKEN = `ghp_${'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8'}`;
const leaked = (m: Macs): boolean => git(m.bare, 'log', '-p', '-m', '--all').includes(TOKEN);
const withKey = (text: string): string => `${text}// ${TOKEN}\n`;

describe('a secret in an earlier version of an unpushed commit', () => {
  it('a held code file: neither the sleep that settles it nor the team\'s text put back lets the key out', async () => {
    for (const end of ['sleep', 'by hand'] as const) {
      const m = await twoMacs();
      await bothChanged(m, [CODE]);
      await sync(m.b);
      write(m.b, CODE, withKey(code('30 (B)')));
      git(m.b, 'commit', '-qam', 'agent work');
      if (end === 'sleep') {
        const old = new Date(Date.now() - 3 * 60 * 60_000);
        utimesSync(join(m.b, CODE), old, old);
        // With the key in it the file is kept out: sleep leaves it alone.
        expect((await prepareHeld(ctx(m.b))).drafts).toEqual([]);
        // The key gone, it waits for sleep again.
        write(m.b, CODE, code('30 (B)'));
        utimesSync(join(m.b, CODE), old, old);
        const d = (await prepareHeld(ctx(m.b))).drafts[0]!;
        expect(await settleHeld(ctx(m.b), d.id, { take: 'team', how: 'theirs' })).toEqual({ ok: true, state: 'applied' });
      } else write(m.b, CODE, code('20 (A)'));
      for (let i = 0; i < 3; i++) {
        // In the end the code is the team's: the commits with the key go, nothing is left to send.
        const r = await sync(m.b);
        // Put back by hand the hold ends at the second sync; until then the push waits.
        expect(end === 'by hand' && i === 0 ? ['blocked-scrub'] : ['pushed', 'noop'], end).toContain(r.action);
        expect(leaked(m), end).toBe(false);
      }
      expect(held(m.b)).toEqual([]);
      expect(git(m.b, 'log', '-p', '-m', 'origin/main..HEAD')).toBe('');
      expect(git(m.b, 'rev-parse', 'HEAD')).toBe(git(m.bare, 'rev-parse', 'main'));
      expect(read(m.b, CODE)).toBe(code('20 (A)'));
    }
  });

  it('brain commits become one without it, and the sync goes on by itself; a file never held is read the same', async () => {
    const m = await twoMacs();
    write(m.b, NOTE, note('- The price is 10.', `- key ${TOKEN}\n`));
    git(m.b, 'commit', '-qam', 'agent work');
    write(m.b, NOTE, note('- The price is 11.'));
    write(m.b, '_dream_context/knowledge/more.md', '# more\n');
    write(m.b, 'src/unsent.ts', 'staged by somebody\n');
    for (let i = 0; i < 2; i++) {
      const r = await sync(m.b); // project code still to be sent rides in the same range
      expect(r.action).toBe('blocked-scrub');
      expect(r.note).toContain('git reset --soft origin/main');
      expect(JSON.stringify(r)).not.toContain(TOKEN);
      expect(leaked(m)).toBe(false);
    }
    // The way out the note names.
    git(m.b, 'reset', '-q', '--soft', 'origin/main');
    git(m.b, 'commit', '-qm', 'work');
    expect((await sync(m.b)).action).toBe('pushed');
    expect(remote(m, 'src/unsent.ts')).toBe('staged by somebody\n');
    expect(leaked(m)).toBe(false);

    const n = await twoMacs();
    write(n.b, NOTE, note('- The price is 10.', `- key ${TOKEN}\n`));
    git(n.b, 'commit', '-qam', 'agent work');
    write(n.b, NOTE, note('- The price is 11.'));
    write(n.b, '_dream_context/knowledge/more.md', '# more\n');
    expect((await sync(n.b)).action).toBe('pushed');
    expect(remote(n, NOTE)).toBe(note('- The price is 11.'));
    expect(remote(n, '_dream_context/knowledge/more.md')).toBe('# more\n');
    expect(leaked(n)).toBe(false);
    expect(git(n.b, 'status', '--porcelain')).toBe('');
    expect(git(n.b, 'rev-parse', 'HEAD')).toBe(git(n.bare, 'rev-parse', 'main'));
  });

  it('a held brain file, with a hold still open and a merge in the range', async () => {
    const m = await twoMacs();
    await bothChanged(m, [JSON_FILE]);
    await sync(m.b);
    write(m.b, JSON_FILE, json(TOKEN));
    git(m.b, 'commit', '-qam', 'agent work');
    write(m.b, JSON_FILE, json('30 (B)'));
    write(m.a, '_dream_context/knowledge/other.md', '# other\n');
    await sync(m.a);
    expect((await sync(m.b)).action).toBe('blocked-scrub'); // held: it waits (criterion 18)
    expect(leaked(m)).toBe(false);
    expect(remote(m, JSON_FILE)).toBe(json('20 (A)'));
    expect(read(m.b, JSON_FILE)).toBe(json('30 (B)'));
    expect(heldNames(m.b)).toEqual([JSON_FILE]);
    // Sleep settles it: the push goes on by itself, without the key.
    const d = (await prepareHeld(ctx(m.b))).drafts[0]!;
    writeFileSync(d.draft, json('joined'));
    expect(await settleHeld(ctx(m.b), d.id, { draft: true, how: 'x' })).toEqual({ ok: true, state: 'applied' });
    expect((await sync(m.b)).action).toBe('pushed');
    expect(remote(m, JSON_FILE)).toBe(json('joined'));
    expect(remote(m, '_dream_context/knowledge/other.md')).toBe('# other\n');
    expect(leaked(m)).toBe(false);
  });
});

describe('nothing leaves unread', () => {
  it.each(['auto', 'push-only'] as const)('%s: a new branch another remote already has is read for origin all the same', async (mode) => {
    const m = await twoMacs();
    const backup = temp('dc-backup-');
    git(backup, 'init', '-q', '--bare');
    git(m.b, 'remote', 'add', 'backup', backup);
    git(m.b, 'switch', '-q', '-c', 'feature');
    write(m.b, 'src/k.ts', withKey('1\n'));
    git(m.b, 'add', '-A'); git(m.b, 'commit', '-qm', 'work'); git(m.b, 'push', '-q', 'backup', 'feature');
    expect(unsent(m.b, { tip: 'HEAD', has: remoteHas(m.b, 'origin', 'feature', process.env).has })).toHaveLength(1);
    expect((await sync(m.b, mode)).action).toBe('blocked-scrub');
    expect(leaked(m)).toBe(false);
  });

  it('a commit made while the gate reads waits, also when the ones it read are joined', async () => {
    const m = await twoMacs();
    write(m.b, NOTE, note('- The price is 10.', `- key ${TOKEN}\n`));
    git(m.b, 'commit', '-qam', 'agent work');
    write(m.b, NOTE, note('- The price is 11.'));
    const late = `ghp_${'Z9y8X7w6V5u4T3s2R1q0P9o8N7m6L5k4J3h2'}`;
    let once = true;
    const r = await runBrainSync({ cwd: ctx(m.b), mode: 'auto' }, { scrubCommitRange: (cwd: string, what: Unsent) => {
      const hits = scrubCommitRange(cwd, what);
      if (once) {
        once = false;
        write(m.b, 'src/late.ts', `// ${late}\n`);
        git(m.b, 'add', '-A'); git(m.b, 'commit', '-qm', 'late code');
      }
      return hits;
    } });
    expect(once).toBe(false);
    expect(r.action).toBe('blocked-scrub');
    expect(leaked(m)).toBe(false);
    expect(git(m.bare, 'log', '-p', '--all')).not.toContain(late);
    expect(git(m.b, 'log', '--format=%s')).toContain('late code'); // never squashed with the rest
  });

  /** B pushed a key and took it out again, by hand; then `origin` is another place, or lost that branch. */
  const forgotten = async (what: string): Promise<{ m: Macs; at: string }> => {
    const m = await twoMacs();
    write(m.b, 'src/k.ts', withKey('1\n'));
    git(m.b, 'add', '-A'); git(m.b, 'commit', '-qm', 'k'); git(m.b, 'push', '-q', 'origin', 'main');
    write(m.b, 'src/k.ts', 'clean\n'); git(m.b, 'commit', '-qam', 'clean'); git(m.b, 'push', '-q', 'origin', 'main');
    const fresh = temp('dc-new-origin-');
    git(fresh, 'init', '-q', '--bare', '-b', 'main');
    if (what === 'a new address') git(m.b, 'remote', 'set-url', 'origin', fresh);
    else if (what === 'a push address of its own') git(m.b, 'remote', 'set-url', '--push', 'origin', fresh);
    else { git(m.bare, 'update-ref', '-d', 'refs/heads/main'); return { m, at: m.bare }; }
    return { m, at: fresh };
  };
  const WAYS = ['auto', 'push-only', '--continue'] as const;
  it.each(['a new address', 'the branch deleted there', 'a push address of its own'].flatMap((what) => WAYS.map((way) => [what, way] as const)))('`origin` has %s, %s: the whole history is read again', async (what, way) => {
    const { m, at } = await forgotten(what);
    write(m.b, 'src/new.ts', 'n\n');
    if (way === '--continue') {
      git(m.b, 'add', '-A'); git(m.b, 'commit', '-qm', 'n');
      git(m.b, 'switch', '-q', '-c', 'side', 'HEAD~1'); write(m.b, 'src/side.ts', 's\n'); git(m.b, 'add', '-A'); git(m.b, 'commit', '-qm', 's');
      git(m.b, 'switch', '-q', 'main'); git(m.b, 'merge', '-q', '--no-ff', '--no-commit', 'side');
    }
    const r = await (way === '--continue' ? sync(m.b, 'auto', { continue: true }) : sync(m.b, way));
    expect(r.action).toBe('blocked-scrub');
    expect(r.note).toContain('Nothing was pushed');
    expect(git(at, 'for-each-ref')).toBe('');
  });

  it('a new address that does not answer: nothing is sent, the sync says so', async () => {
    const m = await twoMacs();
    git(m.b, 'remote', 'set-url', 'origin', join(temp('dc-gone-'), 'none'));
    write(m.b, 'src/new.ts', 'n\n');
    await expect(sync(m.b, 'push-only')).rejects.toThrow();
    expect(remote(m, 'src/new.ts')).toBeNull();
  });

  it('a push address with a password that does not answer: no error text and no log has the password', async () => {
    const m = await twoMacs();
    git(m.b, 'remote', 'set-url', '--push', 'origin', 'http://someone:pa/s#s-w0rd@127.0.0.1:9/x.git?token=s-w0rd');
    write(m.b, 'src/new.ts', 'n\n');
    const err = await sync(m.b).then(() => null, (e: Error & { stderr?: string }) => e);
    expect(err?.message).toContain('127.0.0.1');
    expect(`${err!.message}\n${err!.stderr}\n${err!.stack}\n${syncLog(m.b)}`).not.toContain('w0rd');
    expect(remote(m, 'src/new.ts')).toBeNull();
  });

  it.each([['not fetched yet', false], ['fetched already', true]])('push-only behind the team, %s: the update is merged first, and a held file stays the team\'s', async (_n, fetched) => {
    const m = await twoMacs();
    await bothChanged(m, [CODE]); await sync(m.b);
    write(m.a, CODE, code('21 (A)')); await sync(m.a);
    if (fetched) git(m.b, 'fetch', '-q');
    else git(m.b, 'commit', '-qam', 'agent work');
    write(m.b, 'src/new.ts', 'n\n');
    expect((await sync(m.b, 'push-only')).action).toBe('pushed');
    expect(remote(m, CODE)).toBe(code('21 (A)'));
    expect(remote(m, 'src/new.ts')).toBe('n\n');
    expect(read(m.b, CODE)).toBe(code('30 (B)'));
  });

  it('a new branch does not trip over what the team has had for long', async () => {
    const m = await twoMacs();
    write(m.a, 'src/k.ts', withKey('1\n')); git(m.a, 'add', '-A'); git(m.a, 'commit', '-qm', 'k'); git(m.a, 'push', '-q', 'origin', 'main');
    git(m.b, 'pull', '-q'); git(m.b, 'switch', '-q', '-c', 'feature');
    write(m.b, 'src/n.ts', 'n\n');
    expect((await sync(m.b)).action).toBe('pushed');
  });
});

describe('what the gate reads', () => {
  it('the range\'s end and its past apart, each once; what the team already has is not read again', async () => {
    const m = await twoMacs({ 'src/old.ts': `const k = '${TOKEN.replace('ghp', 'xxx')}';\n` });
    write(m.b, 'src/new.ts', withKey('1\n'));
    git(m.b, 'add', '-A'); git(m.b, 'commit', '-qm', '1');
    write(m.b, 'src/new.ts', withKey('2\n'));
    git(m.b, 'commit', '-qam', '2');
    expect(scrubCommitRange(m.b, { tip: 'HEAD', team: 'origin/main', has: ['origin/main'] }).map((h) => [h.file, h.past])).toEqual([['src/new.ts', undefined]]);
    write(m.b, 'src/new.ts', '3\n');
    git(m.b, 'commit', '-qam', '3');
    expect(scrubCommitRange(m.b, { tip: 'HEAD', team: 'origin/main', has: ['origin/main'] }).map((h) => [h.file, h.past])).toEqual([['src/new.ts', true]]);
    git(m.b, 'reset', '-q', '--hard', 'origin/main');
    expect(scrubCommitRange(m.b, { tip: 'HEAD', team: 'origin/main', has: ['origin/main'] })).toEqual([]);
    expect(() => scrubCommitRange(m.b, { tip: 'HEAD', team: 'origin/none', has: [] })).toThrow(); // not read is not clean
  });
});
