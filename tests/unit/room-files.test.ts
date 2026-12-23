import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readRoomFiles } from '../../src/lib/telegram/room-files.js';

const PNG = Buffer.from('89504e470d0a1a0a00000000', 'hex');
let base: string;
let project: string;
let brain: string;
const put = (rel: string, data: Buffer | string = PNG, root = project): string => {
  const p = join(root, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, data);
  return p;
};
const read = (p: string, mediaRoots: string[] = []) => readRoomFiles([p], { projectRoot: project, mediaRoots, brain, isGitIgnored: () => false });

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'room-files-')));
  project = join(base, 'proj');
  brain = join(project, '_dream_context');
  mkdirSync(brain, { recursive: true });
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

describe('what a shared room may get from the brain\'s working folder', () => {
  it('a picture, clip or PDF the agent made under tmp/ goes, also from a scratch project with a brain of its own', () => {
    for (const p of [
      put('_dream_context/tmp/rapor/a.png'),
      put('_dream_context/tmp/deneme/_dream_context/reports/a.png'),
      put('_dream_context/tmp/deneme/_dream_context/tmp/a.png'),
      put('_dream_context/tmp/a.pdf', '%PDF-1.7 x'),
      put('_dream_context/tmp/a.mp4', Buffer.from('000000186674797000', 'hex')),
    ]) expect(read(p), p).toMatchObject({ ok: true });
    const wt = join(base, 'wt');
    expect(read(put('_dream_context/tmp/x/_dream_context/reports/a.png', PNG, wt), [wt])).toMatchObject({ ok: true });
  });

  it('goes too when the project\'s brain is a link to its real place', () => {
    const real = join(base, 'vault');
    mkdirSync(join(real, 'tmp'), { recursive: true });
    writeFileSync(join(real, 'tmp', 'a.png'), PNG);
    mkdirSync(join(real, 'people'));
    writeFileSync(join(real, 'people', 'a.png'), PNG);
    rmSync(brain, { recursive: true });
    symlinkSync(real, brain);
    expect(read(join(brain, 'tmp', 'a.png'))).toMatchObject({ ok: true });
    expect(read(join(brain, 'people', 'a.png')).ok).toBe(false);
  });

  it('private pages stay closed, in this brain and in a copy of one under tmp/', () => {
    for (const rel of ['people/a.png', 'state/a.png', 'core/a.png', 'knowledge/a.png', 'lab/a.png', 'inbox/a.png', 'people/mehmet.md', 'state/.secrets.json']) {
      expect(read(put(`_dream_context/${rel}`)).ok, rel).toBe(false);
      expect(read(put(`_dream_context/tmp/kopya/_dream_context/${rel}`)).ok, `copy ${rel}`).toBe(false);
    }
    for (const rel of ['.env', 'oturum.jsonl', 'notlar.md', 'credentials.json']) expect(read(put(`_dream_context/tmp/${rel}`, 'x')).ok, rel).toBe(false);
  });

  it('a link never goes, wherever it leads; a link folder leads nowhere private', () => {
    const secret = put('_dream_context/people/a.png');
    mkdirSync(join(brain, 'tmp'), { recursive: true });
    symlinkSync(secret, join(brain, 'tmp', 'l.png'));
    symlinkSync(join(brain, 'people'), join(brain, 'tmp', 'd'));
    expect(read(join(brain, 'tmp', 'l.png')).ok).toBe(false);
    expect(read(join(brain, 'tmp', 'd', 'a.png')).ok).toBe(false);
  });

  it('a refusal names the rule and what to do instead', () => {
    const page = read(put('_dream_context/tmp/rapor.html', '<html>'));
    expect(page).toMatchObject({ ok: false, message: expect.stringMatching(/^rapor\.html is a private page of the brain .*export it as a picture or PDF/) });
    const outside = read(put('x/a.png', PNG, base));
    expect(outside).toMatchObject({ ok: false, message: expect.stringMatching(/outside_root.*copy a picture/) });
  });
});
