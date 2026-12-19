import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { configLinkRefusal } from '../../src/lib/config-link-path.js';

/** A read of Claude's saved output through the account home's `projects` link goes back with the real path. */
describe('configLinkRefusal', () => {
  let root: string;
  let home: string;
  let real: string;
  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'cfg-link-')));
    real = join(root, 'dot-claude', 'projects');
    home = join(root, 'accounts', 'me');
    mkdirSync(real, { recursive: true });
    mkdirSync(home, { recursive: true });
    symlinkSync(real, join(home, 'projects'));
  });
  afterEach(() => { rmSync(root, { recursive: true, force: true }); });

  const saved = (base: string): string => `${base}/-Users-x-brain/abc/tool-results/b1.txt`;

  it('the stuck shape: a sed read through the link is sent back on the real path, verbatim otherwise', () => {
    const cmd = `F=${saved(join(home, 'projects'))}; sed -n '50,$p' $F | head -c 9000`;
    const out = configLinkRefusal(cmd, { CLAUDE_CONFIG_DIR: home });
    expect(out).toMatch(/^Not run: /);
    expect(out).toContain(`exactly: F=${saved(real)}; sed -n '50,$p' $F | head -c 9000`);
    expect(out).toMatch(/Read tool/);
  });

  it('a trailing slash on the account home still matches; every occurrence is rewritten', () => {
    const p = saved(join(home, 'projects'));
    const out = configLinkRefusal(`head ${p}; tail ${p}`, { CLAUDE_CONFIG_DIR: `${home}/` });
    expect(out).toContain(`exactly: head ${saved(real)}; tail ${saved(real)}`);
  });

  it('leaves everything else alone', () => {
    // The real path, a project file, no account home, a relative home.
    expect(configLinkRefusal(`sed -n '50,$p' ${saved(real)}`, { CLAUDE_CONFIG_DIR: home })).toBeNull();
    expect(configLinkRefusal("sed -n '1,$p' _dream_context/state/.super/handoff.md", { CLAUDE_CONFIG_DIR: home })).toBeNull();
    expect(configLinkRefusal(`cat ${saved(join(home, 'projects'))}`, {})).toBeNull();
    expect(configLinkRefusal('cat accounts/me/projects/x', { CLAUDE_CONFIG_DIR: 'accounts/me' })).toBeNull();
    // The account home itself named, not its projects folder.
    expect(configLinkRefusal(`ls ${home}`, { CLAUDE_CONFIG_DIR: home })).toBeNull();
  });

  it('a real (unlinked) projects folder, or one that cannot be resolved, is not refused', () => {
    const plain = join(root, 'accounts', 'plain');
    mkdirSync(join(plain, 'projects'), { recursive: true });
    expect(configLinkRefusal(`cat ${plain}/projects/a/b.txt`, { CLAUDE_CONFIG_DIR: plain })).toBeNull();
    const gone = join(root, 'accounts', 'gone');
    expect(configLinkRefusal(`cat ${gone}/projects/a/b.txt`, { CLAUDE_CONFIG_DIR: gone })).toBeNull();
  });

  it('never refuses its own retry: a real path that still holds the link path goes through', () => {
    const fake = (p: string): string => `/private${p}`;
    expect(configLinkRefusal('cat /tmp/x/projects/a/b.txt', { CLAUDE_CONFIG_DIR: '/tmp/x' }, fake)).toBeNull();
  });
});
