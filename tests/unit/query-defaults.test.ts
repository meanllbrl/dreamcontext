/**
 * The query client's defaults after plan yeniden-indirme-kok C4: no timer on page data, and
 * every owner of a client binds it to the change hub in the same file (a client the hub does not
 * carry would silently keep the former 15 s interval).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

(globalThis as { window?: unknown }).window ??= new EventTarget();
const iq = await import('../../dashboard/src/lib/instanceQueryClient.js');
const hubMod = await import('../../dashboard/src/lib/changeFeedHub.js');

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) return files(p);
    return /\.tsx?$/.test(n) && !/\.test\./.test(n) ? [p] : [];
  });
}

describe('query client defaults', () => {
  it('a client the hub carries has no default interval and no focus refetch', () => {
    const hub = new hubMod.ChangeFeedHub({
      fetchChanges: () => new Promise(() => {}), now: () => 0, nextDelay: () => 5000, visible: () => true,
      setTimer: () => 0, clearTimer: () => undefined, warn: () => undefined,
    });
    hubMod.resetChangeHubForTests(hub);
    const qc = iq.createInstanceQueryClient();
    const off = iq.bindChangeFeed(qc, 'v');
    const d = qc.getDefaultOptions().queries!;
    const query = { queryKey: ['tasks'] };
    expect((d.refetchInterval as (q: unknown) => unknown)(query)).toBe(false);
    expect((d.refetchOnWindowFocus as (q: unknown) => unknown)(query)).toBe(false);
    // A query the hub does not vouch for (`outside`: machine state like the setup chip) keeps
    // the former focus refetch.
    expect((d.refetchOnWindowFocus as (q: unknown) => unknown)({ queryKey: ['onboarding-readiness'] })).toBe(true);
    expect(typeof d.persister).toBe('function'); // the fetchStartedAt stamp
    off();
    hubMod.resetChangeHubForTests(null);
  });

  it('every caller of createInstanceQueryClient binds the change hub in the same file', () => {
    const owners = files(join(ROOT, 'dashboard/src'))
      .map((p) => ({ rel: relative(ROOT, p).split(sep).join('/'), text: readFileSync(p, 'utf-8') }))
      .filter((f) => /createInstanceQueryClient\(\)/.test(f.text) && !f.rel.endsWith('lib/instanceQueryClient.ts'));
    expect(owners.map((o) => o.rel).sort()).toEqual([
      'dashboard/src/App.tsx',
      'dashboard/src/ProjectInstance.tsx',
      'dashboard/src/components/aiteam/GlobalTeamInstance.tsx',
      'dashboard/src/components/embed/EmbedRoot.tsx',
      'dashboard/src/components/phone/LabScope.tsx',
      'dashboard/src/components/threads/ThreadsInstance.tsx',
    ]);
    // The phone's Lab (insight-widget I6) caches one client per project, shared by several
    // subtrees, so it binds the hub once per project by a count (bindChangeFeed, the call
    // useChangeFeed makes) while any subtree is mounted: the same binding, held in an effect.
    const LAB = 'dashboard/src/components/phone/LabScope.tsx';
    for (const o of owners) {
      if (o.rel !== LAB) { expect(o.text, o.rel).toMatch(/useChangeFeed\(/); continue; }
      expect(o.text).toMatch(/const qc = labClientFor\(vault\);\s*const unreg = registerInstanceClient\(qc\);\s*const unbind = bindChangeFeed\(qc, vault\);/);
      expect(o.text).toMatch(/useEffect\(\(\) => holdFeed\(vault\), \[vault\]\);/);
      expect(o.text).toMatch(/<QueryClientProvider client=\{labClientFor\(vault\)\}>/);
    }
  });
});
