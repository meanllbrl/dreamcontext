import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { describe, it, expect } from 'vitest';
import { mirrorHomeForChild, wrapSpawn } from '../setup/windows-home.js';

/** The Windows test-harness rule (tests/setup/windows-home.ts) for a spawned child's env. */
describe('mirrorHomeForChild', () => {
  const parent = { USERPROFILE: 'C:\\Users\\runner', HOME: undefined };

  it('a HOME the test chose becomes the child\'s USERPROFILE (what os.homedir reads on Windows)', () => {
    expect(mirrorHomeForChild({ HOME: 'C:\\t\\home', USERPROFILE: 'C:\\Users\\runner' }, parent).USERPROFILE).toBe('C:\\t\\home');
    expect(mirrorHomeForChild({ HOME: 'C:\\t\\home' }, parent).USERPROFILE).toBe('C:\\t\\home');
  });

  it('keeps a USERPROFILE the test set itself, and an env without HOME untouched', () => {
    expect(mirrorHomeForChild({ HOME: 'C:\\a', USERPROFILE: 'C:\\b' }, parent).USERPROFILE).toBe('C:\\b');
    const env = { PATH: 'x' };
    expect(mirrorHomeForChild(env, parent)).toBe(env);
  });
});

describe('wrapSpawn', () => {
  const PRINT = ['-e', 'process.stdout.write(`${process.env.HOME}|${process.env.USERPROFILE}`); process.stderr.write("err")'];
  const parent = { USERPROFILE: 'C:\\Users\\runner' };
  const env = () => ({ ...process.env, HOME: 'C:\\t\\home', USERPROFILE: undefined });

  it('a promisified execFile still answers { stdout, stderr }, with the home mirrored', async () => {
    const run = promisify(wrapSpawn(execFile as never, parent) as unknown as typeof execFile);
    expect(await run(process.execPath, PRINT, { env: env() })).toEqual({ stdout: 'C:\\t\\home|C:\\t\\home', stderr: 'err' });
  });

  it('the callback form is mirrored too, and the caller\'s own options are left alone', async () => {
    const mine = { env: env() };
    const out = await new Promise((done) => {
      (wrapSpawn(execFile as never, parent) as unknown as typeof execFile)(process.execPath, PRINT, mine, (_e, stdout) => done(String(stdout)));
    });
    expect(out).toBe('C:\\t\\home|C:\\t\\home');
    expect(mine.env.USERPROFILE).toBeUndefined();
  });
});
