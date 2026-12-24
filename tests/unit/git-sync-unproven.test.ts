import { afterEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { commitTree, dropHeld, holdUnproven, makeHolds, readHeld, saveHeld, treeWith, unproven, type HeldFile } from '../../src/lib/git-sync/held-files.js';
import { sendCommit } from '../../src/lib/git-sync/push-door.js';
import { cleanUp, git, temp, write } from '../setup/two-macs.js';

/**
 * THE ONE RULE at the push door: a version of the team's leaves the remote only when it is proven
 * seen. Asked with two commits and the receipts alone, so whatever way a text came to be in the
 * commit (a stash, a branch, a hand-made pull or merge), the row here is the same.
 */

afterEach(cleanUp);

const F = 'src/app.ts';
const GAP = Array.from({ length: 8 }, (_, i) => `const x${i} = ${i};`).join('\n');
const text = (v: string, more = ''): string => `const price = "${v}";\n${GAP}\n${more}`;
const X = '// a line of the team\n';
const JOINED = text('30 (B) and 20 (A)');

interface Repo { top: string; root: string; base: string; commit: (on: string, body: string | Buffer | null, path?: string) => string; blob: (body: string | Buffer) => string }

function repo(): Repo {
  const top = temp('dc-door-');
  git(top, 'init', '-q', '-b', 'main');
  git(top, 'config', 'user.email', 'b@dreamcontext.local'); git(top, 'config', 'user.name', 'B');
  write(top, F, text('10')); write(top, 'other.ts', 'x\n'); write(top, '_dream_context/a.md', 'a\n');
  git(top, 'add', '-A'); git(top, 'commit', '-qm', 'base');
  const blob = (body: string | Buffer): string => { write(top, '.git/in', body); return git(top, 'hash-object', '-w', '--no-filters', '.git/in').trim(); };
  const commit = (on: string, body: string | Buffer | null, path = F): string => commitTree(top, treeWith(top, on, new Map([[path, body === null ? null : { mode: '100644', sha: blob(body) }]])), [on], 'c');
  return { top, root: join(top, '_dream_context'), base: git(top, 'rev-parse', 'HEAD').trim(), commit, blob };
}

/** My 30 was held against the team's 20 on `main`; ended: a sleep made `result` of it. */
function question(r: Repo, o: { result?: string | null; open?: boolean; also?: string[]; mine?: string | Buffer; team?: string | Buffer } = {}): { t20: string; h: HeldFile } {
  const t20 = r.commit(r.base, o.team ?? text('20 (A)'));
  write(r.top, F, o.mine ?? text('30 (B)'));
  const h = makeHolds(r.root, r.top, 'main', t20, [{ path: F, teamPath: F, reason: 'both-changed', baseSha: r.blob(text('10')) }])[0]!;
  const now = { ...h, texts: [...h.texts!, ...(o.also ?? []).map((t) => r.blob(t))] };
  saveHeld(r.root, now);
  if (!o.open) dropHeld(r.root, now, new Date(), { watch: true, answered: true, result: o.result === null ? null : r.blob(o.result ?? JOINED) });
  return { t20, h };
}

const stopped = (r: Repo, team: string | null, tip: string, branch = 'main'): string[] => unproven(r.root, r.top, branch, team, tip).map((n) => n.path);

describe('a push over a version nobody is known to have seen is stopped', () => {
  it.each<[string, string, string]>([
    ['my old text, back from a stash, over the sleep\'s result', JOINED, text('30 (B)')],
    ['my old text over what the team wrote after the sleep', text('22 (A)', X), text('30 (B)')],
    ['my old text with a line more', JOINED, text('30 (B)', '// mine\n')],
    ['the sleep\'s result over a version the sleep did not have (a hand-made pull, a branch the remote did not have)', text('20 (A)', X).replace('20', '22'), JOINED],
    ['an old buffer of the sleep\'s result over the team\'s next text', text('30 (B) and 21 (A)'), JOINED],
    ['my old text where the remote still has what the sleep answered', text('20 (A)'), text('30 (B)')],
  ])('%s', (_n, there, sent) => {
    const r = repo();
    const { t20 } = question(r);
    const team = r.commit(t20, there);
    expect(stopped(r, team, r.commit(team, sent))).toEqual([F]);
  });

  it('a text of the team\'s that lay on this disk while mine was in a stash', () => {
    const r = repo();
    const { t20 } = question(r, { also: [text('21 (A)')] });
    const team = r.commit(t20, text('22 (A)', X));
    expect(stopped(r, team, r.commit(team, text('21 (A)')))).toEqual([F]);
  });

  it('a file the sleep left deleted', () => {
    const r = repo();
    const { t20 } = question(r, { result: null });
    expect(stopped(r, t20, r.commit(t20, text('30 (B)')))).toEqual([F]);
  });

  it('a picture, by its id', () => {
    const r = repo();
    const [mine, theirs, next] = [Buffer.from([0, 1, 255]), Buffer.from([0, 2, 255]), Buffer.from([0, 3, 255])];
    const { t20 } = question(r, { mine, team: theirs, result: text('x') });
    const team = r.commit(t20, next);
    expect(stopped(r, team, r.commit(team, mine))).toEqual([F]);
  });

  it('my held text on another branch than the one it is held on', () => {
    const r = repo();
    const { t20 } = question(r, { open: true });
    const tip = r.commit(t20, text('30 (B)'));
    expect(stopped(r, t20, tip, 'work')).toEqual([F]);
    expect(stopped(r, t20, r.commit(t20, text('20 (A)', '// mine\n')), 'work')).toEqual([]);
  });

  it('the texts of an earlier question on the same file still count after a second one', () => {
    const r = repo();
    question(r);
    const second = r.commit(r.base, text('50 (A)'));
    write(r.top, F, text('60 (B)'));
    const h = makeHolds(r.root, r.top, 'main', second, [{ path: F, teamPath: F, reason: 'both-changed', baseSha: r.blob(JOINED) }])[0]!;
    dropHeld(r.root, h, new Date(), { watch: true, answered: true, result: r.blob(text('60 (B) and 50 (A)')) });
    expect(stopped(r, second, r.commit(second, text('60 (B) and 50 (A)')))).toEqual([]);
    const team = r.commit(second, text('60 (B) and 50 (A)'));
    expect(stopped(r, team, r.commit(team, text('30 (B)')))).toEqual([F]);
  });
});

describe('ordinary work goes out', () => {
  it.each<[string, string, string]>([
    ['the sleep\'s result over the version it was made from', text('20 (A)'), JOINED],
    ['with a line more', text('20 (A)'), `${JOINED}// mine\n`],
    ['merged with what the team added elsewhere meanwhile', text('20 (A)', X), `${JOINED}${X}`],
    ['the line written anew on top of the result', JOINED, text('40')],
    ['a line more on top of the result', JOINED, `${JOINED}// mine\n`],
    ['an edit of what the team wrote after it', text('22 (A)', X), text('23', X)],
    ['nothing changed there', JOINED, JOINED],
  ])('%s', (_n, there, sent) => {
    const r = repo();
    const { t20 } = question(r);
    const team = r.commit(t20, there);
    expect(stopped(r, team, r.commit(team, sent))).toEqual([]);
  });

  it('the sleep\'s result where the remote still has the text it all began with: the team\'s came by a merge here', () => {
    const r = repo();
    question(r);
    expect(stopped(r, r.base, r.commit(r.base, JOINED))).toEqual([]);
    expect(stopped(r, r.base, r.commit(r.base, text('30 (B)')))).toEqual([F]);
  });

  it('the sleep\'s result under my new name of the file; over a version nobody saw it is stopped', () => {
    const NEW = 'src/prices.ts';
    const r = repo();
    const t20 = r.commit(r.base, text('20 (A)'));
    write(r.top, NEW, text('30 (B)'));
    const h = makeHolds(r.root, r.top, 'main', t20, [{ path: NEW, teamPath: F, reason: 'both-changed', baseSha: r.blob(text('10')) }])[0]!;
    dropHeld(r.root, h, new Date(), { watch: true, answered: true, result: r.blob(JOINED) });
    const renamed = (on: string): string => r.commit(r.commit(on, null), JOINED, NEW);
    expect(stopped(r, t20, renamed(t20))).toEqual([]);
    const t22 = r.commit(t20, text('22 (A)', X));
    expect(unproven(r.root, r.top, 'main', t22, renamed(t22))).toMatchObject([{ path: NEW, teamPath: F }]);
  });

  it('a file nobody had a question about, and a branch the remote does not have', () => {
    const r = repo();
    question(r);
    const team = r.commit(r.base, 'theirs\n', 'other.ts');
    expect(stopped(r, team, r.commit(team, 'mine\n', 'other.ts'))).toEqual([]);
    expect(stopped(r, null, r.commit(r.base, text('30 (B)')))).toEqual([]);
  });
});

describe('the door itself', () => {
  it('asks before anything leaves, and what it stopped is held against the team\'s version', async () => {
    const r = repo();
    const { t20 } = question(r);
    const team = r.commit(t20, text('22 (A)', X));
    const tip = r.commit(team, text('30 (B)'));
    const pushed: string[] = [];
    const out = await sendCommit<string>({
      cwd: r.top, remote: 'origin', branch: 'main', network: async (fn) => fn({}), onto: team, commit: () => tip,
      proven: (what) => unproven(r.root, r.top, 'main', what.team, what.tip)[0]?.path ?? null,
      blocks: () => false, found: () => 'secret',
      io: { remoteHas: () => ({ team, has: [team], sameAddress: true }) as never, push: (...a) => { pushed.push(String(a[4])); }, scrubCommitRange: () => [] },
    });
    expect(out).toEqual({ state: 'stopped', stop: F });
    expect(pushed).toEqual([]);
    write(r.top, F, text('30 (B)'));
    holdUnproven(r.root, r.top, 'main', team, unproven(r.root, r.top, 'main', team, tip));
    expect(readHeld(r.root)).toMatchObject([{ path: F, branch: 'main', teamSha: r.blob(text('22 (A)', X)), mineSha: r.blob(text('30 (B)')) }]);
    expect(stopped(r, team, tip)).toEqual([]); // the held gate has it now
  });

  it('every way out hands the door this rule', () => {
    const src = (f: string): string => readFileSync(join(__dirname, '../../src/lib/git-sync', f), 'utf-8');
    expect(src('push-door.ts')).toMatch(/o\.gate\?\.\(what\) \?\? o\.proven\(what\)/);
    expect(src('sync-engine.ts')).toMatch(/d\.unproven\(/);
    expect(src('board-exchange.ts')).toMatch(/\bunproven\(/);
  });
});
