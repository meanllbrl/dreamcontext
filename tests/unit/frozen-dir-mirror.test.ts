import { describe, expect, it } from 'vitest';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { frozenDir, FROZEN_DIR } from '../../eval/harness.js';
import { t1FrozenDir } from '../../scripts/gold-v2-lib.js';

describe('the eval-frozen directory is defined once and mirrored by output', () => {
  it.each(['/tmp/some-home', '/var/folders/x/home with space', homedir()])('agrees for home %s', (home) => {
    expect(frozenDir(home)).toBe(join(home, '.dreamcontext', 'eval-frozen'));
    expect(t1FrozenDir(home)).toBe(frozenDir(home));
  });

  it('agrees on the default home', () => {
    expect(FROZEN_DIR).toBe(frozenDir());
    expect(t1FrozenDir()).toBe(frozenDir());
  });
});
