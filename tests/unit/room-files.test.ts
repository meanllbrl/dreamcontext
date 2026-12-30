import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { zipOf } from '../helpers/zip.js';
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

describe('a zip goes like a picture or a PDF', () => {
  it('from tmp/, a worktree and the temp folder, with its bytes and type; also a routine\'s result', () => {
    const zip = zipOf(['rapor/index.html', '_dream_context/tmp/a.png', '_dream_context/state/assets/x/a.png', '.gitignore']);
    const wt = join(base, 'wt');
    const own = put('_dream_context/tmp/rapor.zip', zip);
    const r = read(own);
    expect(r).toMatchObject({ ok: true, files: [{ photo: false, file: { name: 'rapor.zip', contentType: 'application/zip' } }] });
    expect(r.ok && r.files[0].file.data.equals(zip)).toBe(true);
    expect(read(put('out/rapor.zip', zip, wt), [wt])).toMatchObject({ ok: true });
    const report = put('_dream_context/automations/output/a/r.zip', zip);
    expect(readRoomFiles([report], { projectRoot: project, mediaRoots: [], brain, brainMedia: true })).toMatchObject({ ok: true });
    expect(read(put('_dream_context/tmp/bos.zip', zipOf([])))).toMatchObject({ ok: true });
  });

  it('one that holds a private file is refused by that file\'s name, wherever it lies', () => {
    const wt = join(base, 'wt');
    for (const name of ['kod/.env', 'kod/.env.local', '.npmrc', 'a/server.pem', 'a/my-credentials.txt', '.ssh/config', 'kod/.git/config', 'kod/.GIT/HEAD',
      'p/_dream_context/people/a.md', '_dream_context/core/0.soul.md', '_dream_context/state/a.md', '_dream_context/tmp/k/_dream_context/lab/a.json', 'kod\\.env']) {
      for (const p of [put('_dream_context/tmp/z.zip', zipOf(['ok.txt', name, 'son.txt'])), put('docs/z.zip', zipOf(['ok.txt', name]))]) {
        const r = read(p);
        expect(r.ok, name).toBe(false);
        expect(!r.ok && r.message, name).toContain(`zip it again without ${name}`);
      }
      expect(read(put('z.zip', zipOf([name]), wt), [wt]).ok, name).toBe(false);
    }
    // A name past a prefix (a self-extracting zip) is still read.
    expect(read(put('_dream_context/tmp/on.zip', zipOf(['.env'], Buffer.from('504b0304', 'hex'))))).toMatchObject({ ok: false, message: expect.stringContaining('zip_private') });
  });

  it('a file only named .zip, a cut one and a zip in a private folder stay', () => {
    const zip = zipOf(['a.txt', 'b.txt']);
    for (const data of ['gizli notlar', zip.subarray(0, zip.length - 5), Buffer.concat([Buffer.from('504b0304', 'hex'), Buffer.from('metin')])]) {
      expect(read(put('_dream_context/tmp/a.zip', data))).toMatchObject({ ok: false, message: expect.stringContaining('not_zip') });
    }
    expect(read(put('_dream_context/people/a.zip', zip)).ok).toBe(false);
    symlinkSync(put('_dream_context/tmp/a.zip', zip), join(brain, 'tmp', 'l.zip'));
    expect(read(join(brain, 'tmp', 'l.zip')).ok).toBe(false);
  });
});
