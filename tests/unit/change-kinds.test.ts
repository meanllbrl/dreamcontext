/**
 * Plan yeniden-indirme-kok C2/C7: the kinds of one scope are disjoint file sets and none reaches
 * `tmp/`. Checked on the declared sets themselves, so a new member that overlaps fails here.
 */
import { describe, expect, it } from 'vitest';
import { GLOBAL_KIND_FILES, GLOBAL_KINDS, GLOBAL_PER_VAULT, VAULT_KIND_FILES, VAULT_KINDS, type StampRoot } from '../../src/lib/live-data/change-stamps.js';

/** Does a path of `a`'s set fall into `b`'s set (prefix rules, the match and skip filters)? */
function overlaps(a: StampRoot, b: StampRoot): boolean {
  if (a.base !== b.base) return false;
  const under = (inner: string, outer: string) => inner === outer || inner.startsWith(`${outer}/`);
  // b holds a's path: a's files are b's when b is deep, or when a sits directly in b.
  const holds = (x: StampRoot, y: StampRoot): boolean => {
    if (x.path === y.path) {
      if (x.match && y.match) return x.match.source === y.match.source;
      return true;
    }
    if (!under(x.path, y.path)) return false;
    const rest = x.path.slice(y.path.length + 1);
    if (y.skip?.test(rest)) return false;
    if (y.deep) return true;
    // a direct file of y: only when y's match takes its name
    return !rest.includes('/') && (!y.match || y.match.test(rest));
  };
  return holds(a, b) || holds(b, a);
}

describe('change kinds (C2)', () => {
  it('the vault kinds are pairwise disjoint', () => {
    for (const ka of VAULT_KINDS) for (const kb of VAULT_KINDS) {
      if (ka >= kb) continue;
      for (const a of VAULT_KIND_FILES[ka]) for (const b of VAULT_KIND_FILES[kb]) {
        expect(overlaps(a, b), `${ka}:${a.path} overlaps ${kb}:${b.path}`).toBe(false);
      }
    }
  });

  it('the global kinds are pairwise disjoint (their own and their per-vault members)', () => {
    const all = (k: (typeof GLOBAL_KINDS)[number]) => [...GLOBAL_KIND_FILES[k], ...(GLOBAL_PER_VAULT[k] ?? [])];
    for (const ka of GLOBAL_KINDS) for (const kb of GLOBAL_KINDS) {
      if (ka >= kb) continue;
      for (const a of all(ka)) for (const b of all(kb)) {
        expect(overlaps(a, b), `${ka}:${a.path} overlaps ${kb}:${b.path}`).toBe(false);
      }
    }
  });

  it('no kind reads tmp/', () => {
    const every = [...VAULT_KINDS.flatMap((k) => VAULT_KIND_FILES[k]), ...GLOBAL_KINDS.flatMap((k) => [...GLOBAL_KIND_FILES[k], ...(GLOBAL_PER_VAULT[k] ?? [])])];
    for (const r of every) expect(r.path === 'tmp' || r.path.startsWith('tmp/'), r.path).toBe(false);
  });

  it('the overlap check itself catches an overlap', () => {
    expect(overlaps({ base: 'context', path: 'state', match: /^[^.].*\.md$/ }, { base: 'context', path: 'state/a.md' })).toBe(true);
    expect(overlaps({ base: 'context', path: 'state', match: /^[^.].*\.md$/ }, { base: 'context', path: 'state/.super-agent.json' })).toBe(false);
    expect(overlaps({ base: 'context', path: 'automations', deep: true }, { base: 'context', path: 'automations/posts', deep: true })).toBe(true);
  });
});
