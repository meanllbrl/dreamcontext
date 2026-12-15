/**
 * A Super routine's single-use post grant (slack-uye-botlari C5): the schedule sweep mints one per
 * handed-over fire, `automations post` spends it once (atomic rename), it expires after 6 h and a
 * failed hand-over revokes it. Fictional scope, temp home only.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Set by a test to act between a consumer's read and its rename (another process winning). */
let between: ((file: string) => void) | null = null;
vi.mock('../../src/lib/telegram/config.js', async (orig) => {
  const real = await orig<typeof import('../../src/lib/telegram/config.js')>();
  return {
    ...real,
    readJsonUnder: (base: string, file: string) => {
      const r = real.readJsonUnder(base, file);
      if (between) { const f = between; between = null; f(file); }
      return r;
    },
  };
});

const { POST_GRANT_TTL_MS, consumePostGrant, mintPostGrant, revokePostGrant, sweepPostGrants } = await import('../../src/lib/automations/post-grants.js');
const { accessBase } = await import('../../src/lib/access/profiles.js');

const SCOPE = '0123456789abcdef';
const FIRE = '2026-12-13T06:00:00.000Z';
const NOW = Date.parse(FIRE) + 60_000;
let home: string;
const dir = () => join(accessBase(home), SCOPE, 'post-grants');

beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'pg-home-')); between = null; });
afterEach(() => { rmSync(home, { recursive: true, force: true }); });

describe('post grants', () => {
  it('a minted grant is spent once; a second post of the fire finds nothing', () => {
    mintPostGrant(SCOPE, 'gunluk-ozet', FIRE, NOW, home);
    const g = consumePostGrant(SCOPE, 'gunluk-ozet', NOW + 1000, home);
    expect(g).toMatchObject({ v: 1, slug: 'gunluk-ozet', fireIso: FIRE, exp: NOW + POST_GRANT_TTL_MS });
    expect(consumePostGrant(SCOPE, 'gunluk-ozet', NOW + 2000, home)).toBeNull();
    expect(readdirSync(dir())).toEqual([`gunluk-ozet.${Date.parse(FIRE)}.used`]);
  });

  it('no grant, another routine\'s grant or a revoked one gives nothing', () => {
    expect(consumePostGrant(SCOPE, 'gunluk-ozet', NOW, home)).toBeNull();
    mintPostGrant(SCOPE, 'baska', FIRE, NOW, home);
    expect(consumePostGrant(SCOPE, 'gunluk-ozet', NOW, home)).toBeNull();
    mintPostGrant(SCOPE, 'gunluk-ozet', FIRE, NOW, home);
    revokePostGrant(SCOPE, 'gunluk-ozet', FIRE, home);
    expect(consumePostGrant(SCOPE, 'gunluk-ozet', NOW, home)).toBeNull();
    expect(consumePostGrant(SCOPE, 'baska', NOW, home)?.slug).toBe('baska');
  });

  it('an expired grant gives nothing and is removed', () => {
    mintPostGrant(SCOPE, 'gunluk-ozet', FIRE, NOW, home);
    expect(consumePostGrant(SCOPE, 'gunluk-ozet', NOW + POST_GRANT_TTL_MS, home)).toBeNull();
    expect(readdirSync(dir())).toEqual([]);
  });

  it('a forged file (other slug inside, symlink, bad name) is never spent', () => {
    mkdirSync(dir(), { recursive: true });
    const ms = Date.parse(FIRE);
    writeFileSync(join(dir(), `gunluk-ozet.${ms}.json`), JSON.stringify({ v: 1, slug: 'baska', fireIso: FIRE, exp: NOW + 1e9 }));
    const target = join(home, 'elsewhere.json');
    writeFileSync(target, JSON.stringify({ v: 1, slug: 'gunluk-ozet', fireIso: FIRE, exp: NOW + 1e9 }));
    symlinkSync(target, join(dir(), `gunluk-ozet.${ms + 1}.json`));
    writeFileSync(join(dir(), 'gunluk-ozet.json'), JSON.stringify({ v: 1, slug: 'gunluk-ozet', fireIso: FIRE, exp: NOW + 1e9 }));
    expect(consumePostGrant(SCOPE, 'gunluk-ozet', NOW, home)).toBeNull();
    expect(existsSync(target)).toBe(true);
  });

  it('two consumers at once: the one whose rename lands first wins, the other gets nothing', () => {
    mintPostGrant(SCOPE, 'gunluk-ozet', FIRE, NOW, home);
    // The other process spends the grant between this consumer's read and its rename.
    let other: unknown = 'not run';
    between = () => { other = consumePostGrant(SCOPE, 'gunluk-ozet', NOW, home); };
    const mine = consumePostGrant(SCOPE, 'gunluk-ozet', NOW, home);
    expect(other).toMatchObject({ slug: 'gunluk-ozet' });
    expect(mine).toBeNull();
    // And the plain loser: the file renamed away under it.
    mintPostGrant(SCOPE, 'gunluk-ozet', FIRE, NOW, home);
    between = (file) => { renameSync(file, `${file}.taken`); };
    expect(consumePostGrant(SCOPE, 'gunluk-ozet', NOW, home)).toBeNull();
  });

  it('the newest live fire is spent first; the sweep drops old grants and spent ones', () => {
    const older = '2026-12-12T06:00:00.000Z';
    mintPostGrant(SCOPE, 'gunluk-ozet', older, Date.parse(older), home);
    mintPostGrant(SCOPE, 'gunluk-ozet', FIRE, NOW, home);
    expect(consumePostGrant(SCOPE, 'gunluk-ozet', NOW, home)?.fireIso).toBe(FIRE);
    sweepPostGrants(SCOPE, Date.parse(FIRE) + 25 * 3_600_000, home);
    expect(readdirSync(dir())).toEqual([]);
  });

  it('a bad scope or slug never touches the disk', () => {
    expect(() => mintPostGrant('../x', 'gunluk-ozet', FIRE, NOW, home)).toThrow();
    expect(() => mintPostGrant(SCOPE, '../x', FIRE, NOW, home)).toThrow();
    expect(consumePostGrant(SCOPE, '../x', NOW, home)).toBeNull();
  });
});
