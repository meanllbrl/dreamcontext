/** The bundle an open app runs from outlives the install that replaced it. */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { retireBundle, runningAppDir } from '../../src/lib/running-app-copy.js';

describe('retireBundle', () => {
  let home: string;
  let old: string;
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'dc-running-app-'));
    old = join(home, '.x.app.old-1');
    mkdirSync(old);
    writeFileSync(join(old, 'exe'), 'code');
  });
  afterEach(() => rmSync(home, { recursive: true, force: true }));

  it('keeps the very same files while the app is open, never as a .app', () => {
    const ino = statSync(join(old, 'exe')).ino;
    retireBundle(old, true, home);
    expect(existsSync(old)).toBe(false);
    const kept = readdirSync(runningAppDir(home));
    expect(kept).toHaveLength(1);
    expect(kept[0]).toMatch(/\.bundle$/);
    expect(statSync(join(runningAppDir(home), kept[0], 'exe')).ino).toBe(ino);
  });

  it('deletes it when the app is closed, or when it cannot be kept', () => {
    retireBundle(old, false, home);
    expect(existsSync(old)).toBe(false);
    expect(existsSync(runningAppDir(home))).toBe(false);

    mkdirSync(old);
    mkdirSync(join(home, '.dreamcontext'));
    writeFileSync(runningAppDir(home), 'in the way');
    retireBundle(old, true, home);
    expect(existsSync(old)).toBe(false);
  });
});
