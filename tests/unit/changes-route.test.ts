/**
 * Plan yeniden-indirme-kok C2: the change numbers' two invariants, per kind.
 *   visible: a change in a kind's set (a CLI write, an edit in place, a rename, a delete, a team
 *            pull, a live-list or chat-status change) moves that kind's rev on the next compute;
 *   quiet:   with no change the rev stays, and a write outside a set (tmp/, another kind's file)
 *            moves no kind.
 */
import { appendFileSync, mkdirSync, mkdtempSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  GLOBAL_KINDS, VAULT_KINDS, computeChanges, globalKindRev, vaultKindRev,
  type GlobalKind, type LiveCounters, type VaultKind,
} from '../../src/lib/live-data/change-stamps.js';
import { aged } from '../helpers/aged.js';

let home: string;
let ctx: string;
let ctxB: string;
let live = 0;
let appsStamp = '';
const counters: LiveCounters = { live: () => live, apps: () => appsStamp };

const w = (p: string, text = 'x') => { mkdirSync(join(p, '..'), { recursive: true }); writeFileSync(p, text); aged(p); };

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'changes-route-'));
  const projA = join(home, 'projA');
  const projB = join(home, 'projB');
  ctx = join(projA, '_dream_context');
  ctxB = join(projB, '_dream_context');
  live = 0;
  appsStamp = '';
  // A small vault with a file in every kind's set.
  w(join(ctx, 'state', 'a-task.md'), '---\nname: a\n---\n');
  w(join(ctx, 'knowledge', 'k.md'));
  w(join(ctx, 'knowledge', 'features', 'f.md'));
  w(join(ctx, 'whiteboards', 'b', 'board.json'));
  w(join(ctx, 'media', 'm.json'));
  w(join(ctx, 'automations', 'posts', 'p.json'));
  w(join(ctx, 'apps', 'x.json'));
  w(join(ctx, 'state', '.super-agent.json'), '{}');
  w(join(ctx, 'state', '.super', 'members', 'm.json'), '{}');
  w(join(ctx, 'theses', 't.md'));
  w(join(ctx, 'state', '.agent-sessions.json'), '[]');
  w(join(ctx, 'tmp', 'scratch.txt'));
  w(join(ctxB, 'state', '.super-agent.json'), '{}');
  w(join(ctxB, 'automations', 'threads', 'r.json'));
  w(join(home, '.dreamcontext', 'vaults.json'), '{}');
  w(join(home, '.dreamcontext', 'agents', 'g1', 'soul.md'));
  w(join(home, '.dreamcontext', 'agents', 'g1', 'projects', 'k1', 'posts', 'p.json'));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

async function vaultRevs(c = ctx): Promise<Record<VaultKind, string>> {
  const out = {} as Record<VaultKind, string>;
  for (const k of VAULT_KINDS) out[k] = await vaultKindRev(c, k, { home, counters });
  return out;
}
async function globalRevs(): Promise<Record<GlobalKind, string>> {
  const out = {} as Record<GlobalKind, string>;
  for (const k of GLOBAL_KINDS) out[k] = await globalKindRev(k, [ctx, ctxB], { home, counters });
  return out;
}
/** The kinds whose rev differs. */
const moved = <K extends string>(a: Record<K, string>, b: Record<K, string>): K[] => (Object.keys(a) as K[]).filter((k) => a[k] !== b[k]);

/** A write whose mtime is surely later (some file systems stamp to the second). */
const later = (p: string) => { const t = new Date(Date.now() + 5_000); utimesSync(p, t, t); };

describe('change numbers (C2)', () => {
  it('no change: every rev stays; tmp/ writes move nothing', async () => {
    const a = await vaultRevs();
    const ga = await globalRevs();
    expect(moved(a, await vaultRevs())).toEqual([]);
    w(join(ctx, 'tmp', 'other.txt'));
    appendFileSync(join(ctx, 'tmp', 'scratch.txt'), 'more');
    expect(moved(a, await vaultRevs())).toEqual([]);
    expect(moved(ga, await globalRevs())).toEqual([]);
    for (const v of Object.values(a)) expect(v.startsWith('error:')).toBe(false);
  });

  const cases: Array<[VaultKind, (c: string) => void]> = [
    ['tasks', (c) => w(join(c, 'state', 'new-task.md'))],
    ['knowledge', (c) => { appendFileSync(join(c, 'knowledge', 'k.md'), ' edited in place'); later(join(c, 'knowledge', 'k.md')); }],
    ['whiteboards', (c) => renameSync(join(c, 'whiteboards', 'b', 'board.json'), join(c, 'whiteboards', 'b', 'board2.json'))],
    ['studio', (c) => w(join(c, '..', '.studio', 'asset', 'v1.png'))],
    ['automations', (c) => rmSync(join(c, 'automations', 'posts', 'p.json'))],
    ['apps', (c) => w(join(c, 'apps', 'y.json'))],
    ['super', (c) => { writeFileSync(join(c, 'state', '.super-agent.json'), '{"a":1}'); later(join(c, 'state', '.super-agent.json')); }],
    ['vault', (c) => { writeFileSync(join(c, 'theses', 't.md'), 'changed in place'); later(join(c, 'theses', 't.md')); }],
    ['live', (c) => w(join(c, 'state', '.agent-sessions.json'), '[{"id":1}]')],
  ];
  for (const [kind, change] of cases) {
    it(`a change in ${kind}'s set moves ${kind} and only ${kind}`, async () => {
      const a = await vaultRevs();
      change(ctx);
      expect(moved(a, await vaultRevs())).toEqual([kind]);
    });
  }

  it('a team pull (a whole folder replaced under the server) moves its kinds', async () => {
    const a = await vaultRevs();
    rmSync(join(ctx, 'knowledge'), { recursive: true });
    w(join(ctx, 'knowledge', 'k.md'), 'pulled');
    w(join(ctx, 'state', 'pulled-task.md'));
    expect(moved(a, await vaultRevs()).sort()).toEqual(['knowledge', 'tasks']);
  });

  it('a live-list or chat-status change (the counter) moves live; an App request moves apps', async () => {
    const a = await vaultRevs();
    const ga = await globalRevs();
    live++;
    expect(moved(a, await vaultRevs())).toEqual(['live']);
    expect(moved(ga, await globalRevs())).toEqual(['live']);
    const b = await vaultRevs();
    appsStamp = 'r1:pending;';
    expect(moved(b, await vaultRevs())).toEqual(['apps']);
  });

  it('another vault\'s Super record moves global supers; its thread moves global threads; a global member\'s post moves threads', async () => {
    const ga = await globalRevs();
    writeFileSync(join(ctxB, 'state', '.super-agent.json'), '{"x":1}');
    later(join(ctxB, 'state', '.super-agent.json'));
    expect(moved(ga, await globalRevs())).toEqual(['supers']);
    const gb = await globalRevs();
    w(join(ctxB, 'automations', 'threads', 'r2.json'));
    expect(moved(gb, await globalRevs())).toEqual(['threads']);
    const gc = await globalRevs();
    w(join(home, '.dreamcontext', 'agents', 'g1', 'projects', 'k1', 'posts', 'p2.json'));
    expect(moved(gc, await globalRevs())).toEqual(['threads']);
    const gd = await globalRevs();
    w(join(home, '.dreamcontext', 'agents', 'g2', 'soul.md'));
    expect(moved(gd, await globalRevs())).toEqual(['agents']);
  });

  it('a file vanishing mid-compute is simply not in the set (no error rev)', async () => {
    for (let i = 0; i < 50; i++) w(join(ctx, 'knowledge', `gone-${i}.md`));
    const p = vaultKindRev(ctx, 'knowledge', { home, counters });
    for (let i = 0; i < 50; i++) rmSync(join(ctx, 'knowledge', `gone-${i}.md`), { force: true });
    expect((await p).startsWith('error:')).toBe(false);
  });

  it('computeChanges answers the asked vaults only, by name', async () => {
    const r = await computeChanges([{ name: 'a', contextRoot: ctx }], [ctx, ctxB], { home, counters });
    expect(Object.keys(r.vaults)).toEqual(['a']);
    expect(Object.keys(r.global).sort()).toEqual([...GLOBAL_KINDS].sort());
    expect(Object.keys(r.vaults.a).sort()).toEqual([...VAULT_KINDS].sort());
  });

  it('1,000 tasks compute in well under a second', async () => {
    for (let i = 0; i < 1000; i++) writeFileSync(join(ctx, 'state', `t-${i}.md`), 'x');
    const t0 = performance.now();
    await vaultKindRev(ctx, 'tasks', { home, counters });
    expect(performance.now() - t0).toBeLessThan(1000);
  });
});

describe('GET /api/changes (handler)', () => {
  it('skips an unknown vault name and never takes a path', async () => {
    const keep = process.env.HOME;
    process.env.HOME = home;
    try {
      writeFileSync(join(home, '.dreamcontext', 'vaults.json'), JSON.stringify({ vaults: [{ name: 'a', path: join(home, 'projA') }] }));
      const { handleChangesGet } = await import('../../src/server/routes/changes.js');
      let body = '';
      let status = 0;
      const res = {
        writeHead: (s: number) => { status = s; },
        end: (b?: Buffer | string) => { body = b ? b.toString() : ''; },
        setHeader: () => {}, req: null,
      };
      const req = { url: `/api/changes?vaults=a,nope,${encodeURIComponent(ctx)}`, method: 'GET', headers: {}, socket: {} };
      await handleChangesGet(req as never, res as never);
      expect(status).toBe(200);
      const json = JSON.parse(body);
      expect(Object.keys(json.vaults)).toEqual(['a']);
    } finally { process.env.HOME = keep; }
  });
});
