/**
 * Plan yeniden-indirme-kok C2/C7: the kinds of one scope are disjoint file sets and none reaches
 * `tmp/`. Checked on the declared sets themselves, so a new member that overlaps fails here.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { GLOBAL_KIND_FILES, GLOBAL_KINDS, GLOBAL_PER_VAULT, VAULT_KIND_FILES, VAULT_KINDS, vaultKindRev, type StampRoot } from '../../src/lib/live-data/change-stamps.js';
import { endpointKinds } from '../../src/lib/live-data/endpoint-kinds.js';
import { closeInboxRows, raiseInboxRow } from '../../src/lib/owner-inbox.js';
import { queryKindOf } from '../../dashboard/src/lib/queryKinds.js';
import { markSeen, noteReply, readReadMarks, unseenReplies } from '../../src/lib/super/read-marks.js';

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

describe('the drawer\'s unread count needs no timer (release 0.50.8 load gate)', () => {
  it('a counted reply, and the look that clears it, each move the `super` kind the summary reads', async () => {
    const home = mkdtempSync(join(tmpdir(), 'dc-unread-kind-'));
    try {
      const root = join(home, 'acme-storefront', '_dream_context');
      mkdirSync(join(root, 'state'), { recursive: true });
      expect(endpointKinds('/agent/sessions')?.vault).toContain('super');
      const rev = () => vaultKindRev(root, 'super', { home });
      const before = await rev();
      await noteReply(root, 'main', 1000, false);
      expect(unseenReplies(await readReadMarks(root))).toBe(1);
      const counted = await rev();
      expect(counted).not.toBe(before);
      await markSeen(root, 'main', 2000);
      expect(unseenReplies(await readReadMarks(root))).toBe(0);
      expect(await rev()).not.toBe(counted);
    } finally { rmSync(home, { recursive: true, force: true }); }
  });

  it('the drawer bridge re-reads on that move and keeps no tick of its own', () => {
    const bridge = readFileSync(join(__dirname, '../../dashboard/src/components/layout/newshell/DrawerFactsBridge.tsx'), 'utf-8');
    expect(bridge).toMatch(/onKindsMoved\(DRAWER_KINDS, vault, \(\) => \{ p\.poke\(\);/);
    expect(bridge).toMatch(/\}\),\s*(?:\/\/[^\n]*\n\s*)*\(\) => null,\s*\);/);
  });
});

describe('the owner inbox moves its own kind, by its content', () => {
  it('a new row and a closed one move `inbox` alone; the same row written again moves nothing', async () => {
    const home = mkdtempSync(join(tmpdir(), 'dc-inbox-kind-'));
    try {
      const project = join(home, 'acme');
      const root = join(project, '_dream_context');
      mkdirSync(join(root, 'state'), { recursive: true });
      const revs = async () => Object.fromEntries(await Promise.all(VAULT_KINDS.map(async (k) => [k, await vaultKindRev(root, k, { home })] as const)));
      const moved = (a: Record<string, string>, b: Record<string, string>) => Object.keys(b).filter((k) => a[k] !== b[k]);
      const raise = () => raiseInboxRow(project, { kind: 'brain-sync-paused', ref: 'scrub', agent: null, title: 'Stopped', actions: ['dismiss'], dedupeKey: 'x' }, home);
      const none = await revs();
      raise();
      const one = await revs();
      expect(moved(none, one)).toEqual(['inbox']);
      raise();
      expect(moved(one, await revs())).toEqual([]);
      closeInboxRows(project, () => true, home);
      expect(moved(one, await revs())).toEqual(['inbox']);
    } finally { rmSync(home, { recursive: true, force: true }); }
  });

  it('only the inbox query reads it, never the team list', () => {
    expect(queryKindOf(['agents', 'inbox'])).toMatchObject({ kinds: { vault: ['automations', 'inbox'] } });
    expect(queryKindOf(['agents'])).toMatchObject({ kinds: { vault: ['automations'] } });
    expect(endpointKinds('/agents/inbox')?.vault).toContain('inbox');
  });
});
