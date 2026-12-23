import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { syncStateDir } from '../../src/lib/git-sync/sync-run.js';
import { createAgent } from '../../src/lib/agents/store.js';
import { confirmAgentSyncHere } from '../../src/lib/agents/agent-sync.js';
import { listInboxRows } from '../../src/lib/owner-inbox.js';
import { CODE, JSON_FILE, bothChanged, cleanUp, code, ctx, git, has, held, heldNames, json, noNetwork, read, remote, sync, twoMacs, write, type Macs } from '../setup/two-macs.js';

/** What two people changed at the same place is held: my version of it never leaves, everything else does. */

const TOKEN = `ghp_${'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8'}`;

beforeAll(() => noNetwork(true));
afterAll(() => noNetwork(false));
afterEach(() => { cleanUp(); });

describe('criterion 6: my version of a held file never leaves', () => {
  const setup = async (): Promise<Macs> => {
    const m = await twoMacs();
    await bothChanged(m, [JSON_FILE]);
    expect((await sync(m.b)).held).toBe(1);
    return m;
  };

  it('an agent\'s `git add -A && git commit`, with nothing incoming and with an unrelated team commit', async () => {
    const m = await setup();
    for (const incoming of [false, true]) {
      if (incoming) { write(m.a, '_dream_context/knowledge/other.md', '# other\n'); await sync(m.a); }
      write(m.b, JSON_FILE, json(`31 (B) ${incoming}`));
      write(m.b, `src/work-${incoming}.ts`, 'export {};\n');
      git(m.b, 'add', '-A');
      git(m.b, 'commit', '-qm', 'agent work');
      expect(git(m.b, 'status', '--porcelain')).toBe('');
      const r = await sync(m.b);
      expect(r.action).toBe('pushed');
      expect(remote(m, JSON_FILE)).toBe(json('20 (A)'));
      expect(remote(m, `src/work-${incoming}.ts`)).toBe('export {};\n');
      expect(read(m.b, JSON_FILE)).toBe(json(`31 (B) ${incoming}`));
      expect(heldNames(m.b)).toEqual([JSON_FILE]);
    }
  });

  it('the same through a push-only sync', async () => {
    const m = await setup();
    git(m.b, 'add', '-A');
    git(m.b, 'commit', '-qm', 'agent work');
    await sync(m.b, 'push-only');
    expect(remote(m, JSON_FILE)).toBe(json('20 (A)'));
  });

  it('a hand merge that brings a newer team version of the held file: the newer text stays on the remote (r3-critic-3)', async () => {
    const m = await setup();
    write(m.a, JSON_FILE, json('25 (A, newer)'));
    expect((await sync(m.a)).action).toBe('pushed');
    git(m.b, 'add', '-A');
    git(m.b, 'commit', '-qm', 'agent work', '--allow-empty');
    git(m.b, 'fetch', '-q', 'origin');
    git(m.b, 'merge', '-q', '-X', 'theirs', '--no-edit', 'origin/main');
    expect(git(m.b, 'ls-files', '-u')).toBe('');
    const r = await sync(m.b);
    expect(['pushed', 'noop']).toContain(r.action);
    expect(remote(m, JSON_FILE)).toBe(json('25 (A, newer)'));
  });

  it('with checkpoint on open off, a hold does not make the folder "dirty": the pull still runs', async () => {
    const m = await setup();
    write(m.a, '_dream_context/knowledge/other.md', '# other\n');
    await sync(m.a);
    const r = await sync(m.b, 'pull-only', { foreground: true, noCheckpoint: true });
    expect(r.action).toBe('pulled');
    expect(has(m.b, '_dream_context/knowledge/other.md')).toBe(true);
    expect(read(m.b, JSON_FILE)).toBe(json('30 (B)'));
  });

  it('`git clean -fdX` does not forget a hold, and a record nobody can read stops the sync', async () => {
    const m = await setup();
    git(m.b, 'clean', '-fdXq');
    write(m.b, '_dream_context/knowledge/more.md', '# more\n');
    expect((await sync(m.b)).action).toBe('pushed');
    expect(remote(m, JSON_FILE)).toBe(json('20 (A)'));
    expect(heldNames(m.b)).toEqual([JSON_FILE]);

    writeFileSync(join(syncStateDir(ctx(m.b)), 'held.json'), '{"held":');
    write(m.b, '_dream_context/knowledge/more2.md', '# more\n');
    await expect(sync(m.b)).rejects.toThrow(/cannot be read/);
    expect(remote(m, '_dream_context/knowledge/more2.md')).toBeNull();
  });

  it('a hold ends by itself only when this disk has the team\'s version at two syncs in a row (r3-edge-cases-2)', async () => {
    const m = await setup();
    write(m.b, JSON_FILE, json('20 (A)'));
    await sync(m.b);
    expect(heldNames(m.b)).toEqual([JSON_FILE]);
    // A stash hid mine for a moment and it came back: still held.
    write(m.b, JSON_FILE, json('30 (B)'));
    await sync(m.b);
    write(m.b, JSON_FILE, json('20 (A)'));
    await sync(m.b);
    expect(heldNames(m.b)).toEqual([JSON_FILE]);
    await sync(m.b);
    expect(held(m.b)).toEqual([]);
    write(m.b, JSON_FILE, json('40 (B)'));
    await sync(m.b);
    expect(remote(m, JSON_FILE)).toBe(json('40 (B)'));
  });
});

describe('criteria 12 and 18: secrets', () => {
  const OUT = '_dream_context/automations/output/helper/plan.md';
  const text = (line: string): string => `# Plan\n\n${line}\n`;

  it('a file kept out for its secret, changed by the team too, does not stop the rest; the hold stays once the secret is gone (r3-critic-1)', async () => {
    const m = await twoMacs();
    createAgent(ctx(m.a), { slug: 'helper', title: 'helper', prompt: 'Helps.' }, { approve: { now: new Date() } });
    write(m.a, OUT, text('- start'));
    confirmAgentSyncHere(ctx(m.a));
    await sync(m.a);
    expect(remote(m, OUT)).toBe(text('- start'));
    await sync(m.b);
    confirmAgentSyncHere(ctx(m.b));
    await sync(m.b);

    write(m.a, OUT, text('- team line'));
    await sync(m.a);
    write(m.b, OUT, text(`- my line ${TOKEN}`));
    write(m.b, '_dream_context/knowledge/fine.md', '# fine\n');
    expect((await sync(m.b)).action).toBe('pushed');
    expect(remote(m, '_dream_context/knowledge/fine.md')).toBe('# fine\n');
    expect(remote(m, OUT)).toBe(text('- team line'));
    expect(held(m.b)).toMatchObject([{ path: OUT, reason: 'kept-out' }]);
    expect(read(m.b, OUT)).toContain(TOKEN);
    for (let i = 0; i < 2; i++) {
      expect((await sync(m.b)).action).not.toBe('blocked-scrub');
      // His row about the secret stays for as long as it is there.
      expect(listInboxRows(m.b).filter((r) => r.kind === 'secret-held').map((r) => r.ref)).toEqual([OUT]);
    }

    write(m.b, OUT, text('- my line'));
    await sync(m.b);
    expect(held(m.b)).toMatchObject([{ path: OUT, reason: 'both-changed' }]);
    expect(remote(m, OUT)).toBe(text('- team line'));
    expect(git(m.bare, 'log', '-p', 'main')).not.toContain(TOKEN);
  });

  it('a key typed into an already held file is in no commit and stops nothing (r3-critic-2)', async () => {
    const m = await twoMacs();
    await bothChanged(m, [CODE]);
    await sync(m.b);
    write(m.b, CODE, `${code('30 (B)')}const t = '${TOKEN}';\n`);
    write(m.b, '_dream_context/knowledge/fine.md', '# fine\n');
    expect((await sync(m.b)).action).toBe('pushed');
    expect(remote(m, '_dream_context/knowledge/fine.md')).toBe('# fine\n');
    expect(git(m.bare, 'log', '-p', 'main')).not.toContain(TOKEN);
  });

  it('a secret in a COMMIT of a held file stops the push, also when the disk is clean again', async () => {
    const m = await twoMacs();
    await bothChanged(m, [CODE]);
    await sync(m.b);
    write(m.b, CODE, `${code('30 (B)')}const t = '${TOKEN}';\n`);
    git(m.b, 'commit', '-qam', 'agent work');
    write(m.b, CODE, code('30 (B)'));
    const r = await sync(m.b);
    expect(r.action).toBe('blocked-scrub');
    expect(git(m.bare, 'log', '-p', 'main')).not.toContain(TOKEN);
  });

  it('a text file over 1 MB is scrubbed', async () => {
    const m = await twoMacs();
    write(m.b, '_dream_context/knowledge/big.md', `# big\n${'a line of text\n'.repeat(90_000)}\n${TOKEN}\n`);
    const r = await sync(m.b);
    expect(r.action).toBe('blocked-scrub');
    expect(remote(m, '_dream_context/knowledge/big.md')).toBeNull();
  });
});

describe('criterion 19: a hold belongs to its branch', () => {
  it('on main a real edit of the path is sent; the feature branch\'s hold stays', async () => {
    const m = await twoMacs();
    git(m.a, 'switch', '-q', '-c', 'feature');
    await sync(m.a);
    git(m.b, 'fetch', '-q'); git(m.b, 'switch', '-q', 'feature');
    write(m.a, JSON_FILE, json('20 (A)')); await sync(m.a);
    write(m.b, JSON_FILE, json('30 (B)')); await sync(m.b);
    expect(held(m.b)).toMatchObject([{ path: JSON_FILE, branch: 'feature' }]);
    git(m.b, 'checkout', '-q', 'HEAD', '--', JSON_FILE);
    git(m.b, 'switch', '-q', 'main');
    write(m.b, JSON_FILE, json('99 on main'));
    expect((await sync(m.b)).action).toBe('pushed');
    expect(remote(m, JSON_FILE)).toBe(json('99 on main'));
    expect(held(m.b)).toMatchObject([{ path: JSON_FILE, branch: 'feature' }]);
  });
});
