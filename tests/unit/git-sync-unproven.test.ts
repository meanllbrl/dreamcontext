import { afterEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { commitTree, dropHeld, holdUnproven, makeHolds, readHeld, saveHeld, treeWith, unproven, type HeldFile } from '../../src/lib/git-sync/held-files.js';
import { sendCommit } from '../../src/lib/git-sync/push-door.js';
import { cleanUp, git, temp, write } from '../setup/two-macs.js';

/**
 * What the push door asks of a file two people had a question about. Once the question ended: is this my
 * old text, byte for byte? Nothing is guessed from a name or a likeness, and it is asked once.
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
function question(r: Repo, o: { result?: string; open?: boolean; also?: string[]; mine?: string | Buffer; team?: string | Buffer } = {}): string {
  const t20 = r.commit(r.base, o.team ?? text('20 (A)'));
  write(r.top, F, o.mine ?? text('30 (B)'));
  const h = makeHolds(r.root, r.top, 'main', t20, [{ path: F, reason: 'both-changed', baseSha: r.blob(text('10')) }])[0]!;
  const now = { ...h, texts: [...h.texts!, ...(o.also ?? []).map((t) => r.blob(t))] };
  saveHeld(r.root, now);
  if (!o.open) settled(r, now, o.result ?? JOINED);
  return t20;
}
const settled = (r: Repo, h: HeldFile, result: string): void => dropHeld(r.root, h, new Date(), { watch: true, answered: true, shown: h.mineSha, result: r.blob(result) });
const stopped = (r: Repo, team: string | null, tip: string, branch = 'main'): string[] => unproven(r.root, r.top, branch, team, tip).map((n) => n.path);
const NEW = 'src/prices.ts';

describe('my old text, byte for byte, is held', () => {
  it.each<[string, string]>([
    ['over the sleep\'s result', JOINED],
    ['over what the team wrote after the sleep', text('22 (A)', X)],
    ['where the remote still has what the sleep answered', text('20 (A)')],
  ])('%s', (_n, there) => {
    const r = repo();
    const team = r.commit(question(r), there);
    expect(stopped(r, team, r.commit(team, text('30 (B)')))).toEqual([F]);
  });

  it('every text the disk had while the file was held, one of the team\'s too', () => {
    const r = repo();
    const team = r.commit(question(r, { also: [text('21 (A)')] }), text('22 (A)', X));
    expect(stopped(r, team, r.commit(team, text('21 (A)')))).toEqual([F]);
  });

  it('a picture', () => {
    const r = repo();
    const [mine, theirs, next] = [Buffer.from([0, 1, 255]), Buffer.from([0, 2, 255]), Buffer.from([0, 3, 255])];
    const team = r.commit(question(r, { mine, team: theirs, result: text('x') }), next);
    expect(stopped(r, team, r.commit(team, mine))).toEqual([F]);
  });

  it('whatever the file is called now: renamed by the team, by me, the team\'s name gone, a copy beside it', () => {
    const r = repo();
    const team = r.commit(question(r), JOINED);
    const renamed = r.commit(r.commit(team, null), JOINED, NEW);
    expect(stopped(r, renamed, r.commit(renamed, text('30 (B)'), NEW))).toEqual([NEW]);
    expect(stopped(r, team, r.commit(r.commit(team, null), text('30 (B)'), NEW))).toEqual([NEW, F]);
    expect(stopped(r, renamed, r.commit(team, text('30 (B)')))).toEqual([F]);
    expect(stopped(r, team, r.commit(team, text('30 (B)'), 'src/old-prices.ts'))).toEqual(['src/old-prices.ts']);
  });

  it('on a branch the remote does not have, against the commit it grew from', () => {
    const r = repo();
    const team = r.commit(question(r), JOINED);
    git(r.top, 'update-ref', 'refs/remotes/origin/main', team);
    git(r.top, 'update-ref', 'refs/heads/main', r.commit(team, text('30 (B)')));
    expect(stopped(r, null, git(r.top, 'rev-parse', 'HEAD').trim())).toEqual([F]);
  });

  it('sleep\'s answer was this very text: it goes over the versions the sleep had, not over a later one', () => {
    const r = repo();
    const t20 = question(r, { result: text('30 (B)') });
    expect(stopped(r, t20, r.commit(t20, text('30 (B)')))).toEqual([]);
    const t31 = r.commit(r.commit(t20, text('30 (B)')), text('31 (A)'));
    expect(stopped(r, t31, r.commit(t31, text('30 (B)')))).toEqual([F]);
  });

  it('one text in two questions that end in one sleep: it had not come back yet, so nothing is decided about it', () => {
    const r = repo();
    const t20 = question(r, { open: true });
    write(r.top, NEW, text('30 (B)'));
    const two = makeHolds(r.root, r.top, 'main', t20, [{ path: NEW, reason: 'both-changed', baseSha: null }])[0]!;
    settled(r, readHeld(r.root).find((h) => h.path === F)!, JOINED);
    settled(r, two, text('30 (B)'));
    const team = r.commit(t20, text('22 (A)', X));
    expect(stopped(r, team, r.commit(team, text('30 (B)')))).toEqual([F]);
  });

  it('once: what sleep decided about it then stands, a second question on the file changes nothing about the first one\'s texts', () => {
    const r = repo();
    const team = r.commit(question(r), JOINED);
    write(r.top, F, text('60 (B)'));
    settled(r, makeHolds(r.root, r.top, 'main', team, [{ path: F, reason: 'both-changed', baseSha: r.blob(JOINED) }])[0]!, JOINED);
    const back = r.commit(team, text('30 (B)'));
    write(r.top, F, text('30 (B)'));
    holdUnproven(r.root, r.top, 'main', team, unproven(r.root, r.top, 'main', team, back));
    settled(r, readHeld(r.root)[0]!, JOINED);
    expect(stopped(r, team, back)).toEqual([]);
    expect(stopped(r, team, r.commit(team, text('60 (B)')))).toEqual([F]);
  });
});

describe('everything else goes out', () => {
  it.each<[string, string, string]>([
    ['the sleep\'s result', text('20 (A)'), JOINED],
    ['merged with what the team added elsewhere meanwhile', text('20 (A)', X), `${JOINED}${X}`],
    ['the line written anew on top of the result', JOINED, text('40')],
    ['a line more on top of the result', JOINED, `${JOINED}// mine\n`],
    ['an edit of what the team wrote after it', text('22 (A)', X), text('23', X)],
    ['the accepted price: my old text with one line more', JOINED, text('30 (B)', '// mine\n')],
  ])('%s', (_n, there, sent) => {
    const r = repo();
    const team = r.commit(question(r), there);
    expect(stopped(r, team, r.commit(team, sent))).toEqual([]);
  });

  it.each(['', '[]\n', '{}\n'])('too little to be a text of anybody: %j', (mine) => {
    const r = repo();
    const team = r.commit(question(r, { mine }), JOINED);
    expect(stopped(r, team, r.commit(team, mine))).toEqual([]);
  });
});

it('a question still open on another branch: my text is stopped here, an edit of the team\'s goes out', () => {
  const r = repo();
  const t20 = question(r, { open: true });
  expect(stopped(r, t20, r.commit(t20, text('30 (B)')), 'work')).toEqual([F]);
  expect(stopped(r, t20, r.commit(t20, text('20 (A)', '// mine\n')), 'work')).toEqual([]);
});

describe('the door itself', () => {
  it('asks before anything leaves, and what it stopped is held against the team\'s version', async () => {
    const r = repo();
    const team = r.commit(question(r), text('22 (A)', X));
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
