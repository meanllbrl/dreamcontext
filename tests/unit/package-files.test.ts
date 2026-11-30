/**
 * AC13 (D4): the edge service (`services/`, its wrangler config and its own dependencies) never
 * ships in the npm package. Read from npm itself (`npm pack --dry-run`), so a `files` entry or an
 * `.npmignore` change that lets it in is caught, not only the `files` list as written.
 */
import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '..', '..');

describe('the npm package', () => {
  it('package.json#files names nothing under services/', () => {
    const files: string[] = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf-8')).files;
    expect(files.filter((f) => f === 'services' || f.startsWith('services/') || f.startsWith('./services'))).toEqual([]);
  });

  it('npm pack --dry-run lists no services/ path and no wrangler config', () => {
    const out = execFileSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], { cwd: ROOT, encoding: 'utf-8', timeout: 120_000, stdio: ['ignore', 'pipe', 'ignore'] });
    const packs = JSON.parse(out) as Array<{ files: Array<{ path: string }> }>;
    const paths = packs.flatMap((p) => p.files.map((f) => f.path));
    expect(paths.length).toBeGreaterThan(0);
    expect(paths.filter((p) => p.startsWith('services/') || /(^|\/)wrangler\.toml$/.test(p))).toEqual([]);
  }, 150_000);
});
