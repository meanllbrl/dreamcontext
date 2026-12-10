/**
 * The window's change hub (plan yeniden-indirme-kok C4, C7): its two invariants, driven with a
 * REAL QueryClient from the REAL `createInstanceQueryClient` (so the `fetchStartedAt` stamp is the
 * client's own wrapper), a fake `/api/changes`, and a `QueryObserver` per query standing in for
 * `useQuery` (no React renderer under root vitest).
 *
 *  - Freshness: a change in a kind's files shows in that kind's open queries, and no query keeps
 *    data from a fetch that began before a rev it has seen (Decision 7's debt rule).
 *  - Budget: one `/api/changes` per tick however many clients are bound.
 *
 * `window` exists BEFORE React Query loads: query-core decides `isServer` at import time.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

(globalThis as { window?: unknown }).window ??= new EventTarget();

const { QueryObserver } = await import('../../dashboard/node_modules/@tanstack/query-core/build/modern/index.js');
const wa = await import('../../dashboard/src/lib/windowActivity.js');
const iq = await import('../../dashboard/src/lib/instanceQueryClient.js');
const hubMod = await import('../../dashboard/src/lib/changeFeedHub.js');

type QC = ReturnType<typeof iq.createInstanceQueryClient>;
type Revs = Record<string, string>;

interface Deferred<T> { promise: Promise<T>; resolve: (v: T) => void; reject: (e: unknown) => void }
function deferred<T>(): Deferred<T> {
  let resolve!: (v: T) => void; let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

/** A fake server: the revs it answers, every ask counted, optionally held until released. */
function fakeServer() {
  const s = {
    global: {} as Revs,
    vaults: {} as Record<string, Revs>,
    asks: [] as string[][],
    hold: null as Deferred<void> | null,
    fail: false,
  };
  const fetchChanges = async (vaults: readonly string[]) => {
    s.asks.push([...vaults]);
    if (s.hold) await s.hold.promise;
    if (s.fail) throw new Error('offline');
    const out: Record<string, Revs> = {};
    for (const v of vaults) if (s.vaults[v]) out[v] = { ...s.vaults[v] };
    return { global: { ...s.global }, vaults: out, at: Date.now() };
  };
  return { s, fetchChanges };
}

function makeHub(fetchChanges: ReturnType<typeof fakeServer>['fetchChanges']) {
  const hub = new hubMod.ChangeFeedHub({
    fetchChanges,
    now: () => Date.now(),
    nextDelay: () => hubMod.CHANGES_POLL_MS,
    visible: () => true,
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
    warn: () => undefined,
  });
  hubMod.resetChangeHubForTests(hub);
  return hub;
}

/** What `useQuery` mounts; each queryFn call is counted and can be held. */
function observe(qc: QC, key: unknown[], opts: Record<string, unknown> = {}) {
  const calls = { n: 0, holds: [] as Array<Deferred<number>> };
  const obs = new QueryObserver(qc as never, {
    queryKey: key,
    queryFn: () => {
      calls.n += 1;
      if ((opts as { held?: boolean }).held) {
        const d = deferred<number>();
        calls.holds.push(d);
        return d.promise;
      }
      return Promise.resolve(calls.n);
    },
    ...opts,
  } as never);
  const unsub = obs.subscribe(() => {});
  return { calls, unsub, obs };
}

const flush = async (ms = 0) => { await vi.advanceTimersByTimeAsync(ms); };

function bind(qc: QC, scope: string) {
  qc.mount();
  iq.registerInstanceClient(qc);
  return iq.bindChangeFeed(qc, scope);
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000);
  wa.resetWindowActivityForTests();
  iq.resetInstanceRegistryForTests();
});
afterEach(() => {
  hubMod.resetChangeHubForTests(null);
  vi.useRealTimers();
});

describe('freshness (Decision 7)', () => {
  it('data request begun before the rev request, ended after it, a write between: refreshed exactly once more', async () => {
    const { s, fetchChanges } = fakeServer();
    s.vaults.a = { tasks: 'r1' };
    const hub = makeHub(fetchChanges);
    const qc = iq.createInstanceQueryClient();
    bind(qc, 'a');
    await flush(10); // the bind's first ask: r1 seen
    const t = observe(qc, ['tasks'], { held: true });
    await flush(10); // fetch #1 begins (before the write)
    expect(t.calls.n).toBe(1);
    s.vaults.a = { tasks: 'r2' }; // the write
    await hub.tickNow(); // r2 seen while #1 is in flight
    await flush(10);
    expect(t.calls.n).toBe(1); // in flight: not doubled
    t.calls.holds[0]!.resolve(1);
    await flush(10);
    expect(t.calls.n).toBe(2); // owed: once more, after its end
    t.calls.holds[1]!.resolve(2);
    await flush(30_000); // ticks with r2 unchanged
    expect(t.calls.n).toBe(2);
  });

  it('first load: a query with no data in flight when the first revs arrive gets one more fetch, then stops (no loop)', async () => {
    const { s, fetchChanges } = fakeServer();
    s.vaults.a = { tasks: 'r1', knowledge: 'k1' };
    s.hold = deferred<void>();
    makeHub(fetchChanges);
    const qc = iq.createInstanceQueryClient();
    bind(qc, 'a'); // the first ask is held
    const t = observe(qc, ['tasks'], { held: true });
    await flush(10);
    s.hold.resolve(); s.hold = null;
    await flush(10); // revs first seen after fetch #1 began
    t.calls.holds[0]!.resolve(1);
    await flush(10);
    expect(t.calls.n).toBe(2);
    t.calls.holds[1]!.resolve(2);
    await flush(60_000);
    expect(t.calls.n).toBe(2);
  });

  it('an answer whose revs did not move refreshes nothing', async () => {
    const { s, fetchChanges } = fakeServer();
    s.vaults.a = { tasks: 'r1' };
    s.global = { live: 'l1' };
    makeHub(fetchChanges);
    const qc = iq.createInstanceQueryClient();
    bind(qc, 'a');
    await flush(10);
    const t = observe(qc, ['tasks']);
    await flush(10);
    const base = t.calls.n;
    await flush(120_000);
    expect(t.calls.n).toBe(base);
    expect(s.asks.length).toBeGreaterThan(20); // the hub kept asking
  });

  it('a query bound to two kinds is refreshed by either', async () => {
    const { s, fetchChanges } = fakeServer();
    s.vaults.a = { live: 'l1', super: 's1', automations: 'a1' };
    s.global = { agents: 'g1' };
    const hub = makeHub(fetchChanges);
    const qc = iq.createInstanceQueryClient();
    bind(qc, 'a');
    await flush(10);
    const q = observe(qc, ['agent-sessions']);
    await flush(10);
    const base = q.calls.n;
    s.vaults.a = { ...s.vaults.a, super: 's2' };
    await hub.tickNow(); await flush(10);
    expect(q.calls.n).toBe(base + 1);
    s.global = { agents: 'g2' };
    await hub.tickNow(); await flush(10);
    expect(q.calls.n).toBe(base + 2);
  });

  it('a kind another query reads does not move this one', async () => {
    const { s, fetchChanges } = fakeServer();
    s.vaults.a = { tasks: 't1', knowledge: 'k1' };
    const hub = makeHub(fetchChanges);
    const qc = iq.createInstanceQueryClient();
    bind(qc, 'a');
    await flush(10);
    const tasks = observe(qc, ['tasks']);
    const know = observe(qc, ['knowledge']);
    await flush(10);
    const [bt, bk] = [tasks.calls.n, know.calls.n];
    s.vaults.a = { tasks: 't1', knowledge: 'k2' };
    await hub.tickNow(); await flush(10);
    expect(tasks.calls.n).toBe(bt);
    expect(know.calls.n).toBe(bk + 1);
  });

  it('an `outside` query (an open document) is never touched by the hub', async () => {
    const { s, fetchChanges } = fakeServer();
    s.vaults.a = { knowledge: 'k1' };
    const hub = makeHub(fetchChanges);
    const qc = iq.createInstanceQueryClient();
    bind(qc, 'a');
    await flush(10);
    const doc = observe(qc, ['knowledge', 'some-page'], { refetchInterval: false });
    await flush(10);
    const base = doc.calls.n;
    s.vaults.a = { knowledge: 'k2' };
    await hub.tickNow(); await flush(10);
    expect(doc.calls.n).toBe(base);
  });
});

describe('the work-starting poll (dispatch)', () => {
  it('keeps its own background interval, independent of the hub', async () => {
    const { s, fetchChanges } = fakeServer();
    s.vaults.a = { live: 'l1', super: 's1', automations: 'a1' };
    const hub = makeHub(fetchChanges);
    const qc = iq.createInstanceQueryClient();
    bind(qc, 'a');
    await flush(10);
    const d = observe(qc, ['super-member-summaries', 'a'], { refetchInterval: 15_000, refetchIntervalInBackground: true });
    await flush(10);
    const base = d.calls.n;
    s.vaults.a = { ...s.vaults.a, super: 's2' };
    await hub.tickNow(); await flush(10);
    expect(d.calls.n).toBe(base); // not hub-bound
    await flush(45_000);
    expect(d.calls.n).toBe(base + 3); // its own 15 s, every time
  });
});

describe('outage and coming forward', () => {
  it('a failing hub falls back to the former 15 s interval; recovery hands back to the hub', async () => {
    const { s, fetchChanges } = fakeServer();
    s.vaults.a = { tasks: 't1' };
    const hub = makeHub(fetchChanges);
    const qc = iq.createInstanceQueryClient();
    bind(qc, 'a');
    await flush(10);
    const t = observe(qc, ['tasks']);
    await flush(10);
    const base = t.calls.n;
    s.fail = true;
    await hub.tickNow(); await flush(10);
    expect(hub.isFailing).toBe(true);
    await flush(31_000);
    expect(t.calls.n).toBeGreaterThanOrEqual(base + 2); // the fallback interval runs
    s.fail = false;
    await hub.tickNow(); await flush(10);
    expect(hub.isFailing).toBe(false);
    const after = t.calls.n;
    await flush(60_000);
    expect(t.calls.n).toBe(after); // nothing moved: quiet again
  });

  it('a tab hidden while its kind moved re-reads once when it comes forward', async () => {
    const { s, fetchChanges } = fakeServer();
    s.vaults.a = { tasks: 't1' };
    makeHub(fetchChanges);
    const qc = iq.createInstanceQueryClient();
    bind(qc, 'a');
    await flush(10);
    const t = observe(qc, ['tasks']);
    await flush(10);
    iq.setInstanceActive(qc, false);
    await flush(10);
    const base = t.calls.n;
    s.vaults.a = { tasks: 't2' };
    await flush(60_000);
    expect(t.calls.n).toBe(base); // hidden: not asked for, not refreshed
    expect(s.asks.at(-1)).toEqual([]); // its project is not asked while hidden
    iq.setInstanceActive(qc, true);
    await flush(100);
    expect(t.calls.n).toBe(base + 1);
  });

  it('a hidden GLOBAL client whose kind moved meanwhile (another client saw it) re-reads once on coming forward', async () => {
    const { s, fetchChanges } = fakeServer();
    s.global = { agents: 'g1' };
    s.vaults.a = { tasks: 't1' };
    makeHub(fetchChanges);
    const team = iq.createInstanceQueryClient();
    bind(team, 'global');
    const proj = iq.createInstanceQueryClient();
    bind(proj, 'a'); // stays shown: the hub keeps asking, so g2 is SEEN while team is hidden
    await flush(10);
    const ag = observe(team, ['agents']);
    await flush(10);
    iq.setInstanceActive(team, false);
    await flush(10);
    const base = ag.calls.n;
    s.global = { agents: 'g2' };
    await flush(10_000); // seen by the shown client's ticks; team is hidden, not settled
    expect(ag.calls.n).toBe(base);
    iq.setInstanceActive(team, true); // nothing new moves on this ask
    await flush(100);
    expect(ag.calls.n).toBe(base + 1);
    await flush(30_000);
    expect(ag.calls.n).toBe(base + 1); // paid once, no loop
  });

  it('an `error:` rev puts only that kind\'s queries on the former interval', async () => {
    const { s, fetchChanges } = fakeServer();
    s.vaults.a = { tasks: 'error:boot', knowledge: 'k1' };
    const hub = makeHub(fetchChanges);
    const qc = iq.createInstanceQueryClient();
    bind(qc, 'a');
    await flush(10);
    const tasks = observe(qc, ['tasks']);
    const know = observe(qc, ['knowledge']);
    await flush(10);
    const tq = qc.getQueryCache().find({ queryKey: ['tasks'] })!;
    const kq = qc.getQueryCache().find({ queryKey: ['knowledge'] })!;
    expect(hub.fallbackFor(qc as never, tq as never)).toBe(true);
    expect(hub.fallbackFor(qc as never, kq as never)).toBe(false);
    const [bt, bk] = [tasks.calls.n, know.calls.n];
    await flush(46_000);
    expect(tasks.calls.n).toBeGreaterThanOrEqual(bt + 3);
    expect(know.calls.n).toBe(bk);
  });
});

describe('cadence counts from the ask (W2 C12)', () => {
  it('a 2 s slow answer does not stretch the 5 s gap; a very slow one still leaves the least gap', async () => {
    const { s, fetchChanges } = fakeServer();
    s.vaults.a = { tasks: 't1' };
    const slow = async (vaults: readonly string[]) => {
      await new Promise((r) => setTimeout(r, s.asks.length === 0 ? 2_000 : 9_000));
      return fetchChanges(vaults);
    };
    const hub = makeHub(slow as typeof fetchChanges);
    const qc = iq.createInstanceQueryClient();
    bind(qc, 'a');
    await flush(2_100);              // the first ask (begun at 0) answered at 2 s
    expect(s.asks.length).toBe(1);
    await flush(2_800);              // 4.9 s after the first ask began: not yet
    expect(s.asks.length).toBe(1);
    await flush(200);                // 5.1 s: the next ask has begun (and is slow: 9 s)
    // The ask is counted when its answer is built; it is still in flight here.
    await flush(9_000);              // answered at ~14 s
    expect(s.asks.length).toBe(2);
    await flush(900);                // the least gap after a 9 s answer: not yet
    expect(s.asks.length).toBe(2);
    hub.stop();
  });
});

describe('reads outside a query cache (onKindsMoved, W2 C10)', () => {
  it('with the hub up: no timer read; a move of its kind calls back; a failing hub falls back to the cadence', async () => {
    const { s, fetchChanges } = fakeServer();
    s.vaults.far = { super: 'a1', tasks: 's1' };
    const hub = makeHub(fetchChanges);
    let calls = 0;
    const off = hubMod.onKindsMoved({ vault: ['super'], global: [] } as never, 'far', () => { calls += 1; }, 15_000);
    await hub.tickNow(); await flush(10);
    expect(s.asks.at(-1)).toContain('far'); // the hub asks for a vault only a listener names
    const first = calls;
    await flush(60_000);
    expect(calls).toBe(first); // nothing moved: no read at all
    s.vaults.far = { super: 'a2', tasks: 's1' };
    await hub.tickNow(); await flush(10);
    expect(calls).toBe(first + 1);
    s.vaults.far = { super: 'a2', tasks: 's2' };
    await hub.tickNow(); await flush(10);
    expect(calls).toBe(first + 1); // another kind moved: not this listener
    s.fail = true;
    await hub.tickNow(); await flush(10);
    expect(hub.isFailing).toBe(true);
    const failing = calls;
    await flush(31_000);
    expect(calls).toBeGreaterThanOrEqual(failing + 2);
    off();
    const gone = calls;
    await flush(60_000);
    expect(calls).toBe(gone);
  });
});

describe('budget', () => {
  it('five bound clients make the same number of /api/changes asks as one', async () => {
    const one = fakeServer();
    makeHub(one.fetchChanges);
    bind(iq.createInstanceQueryClient(), 'a');
    await flush(60_000);
    const single = one.s.asks.length;
    hubMod.resetChangeHubForTests(null);
    iq.resetInstanceRegistryForTests();

    const five = fakeServer();
    makeHub(five.fetchChanges);
    for (const v of ['a', 'b', 'c', 'global', 'global']) bind(iq.createInstanceQueryClient(), v);
    await flush(60_000);
    // Each bind asks at once (a shown client's kinds), the rest is the one 5 s cadence.
    expect(five.s.asks.length).toBeLessThanOrEqual(single + 4);
    expect(single).toBeLessThanOrEqual(13);
    expect(five.s.asks.at(-1)).toEqual(['a', 'b', 'c']);
  });

  it('the default interval of a hub-bound client is false (no timer)', async () => {
    const { s, fetchChanges } = fakeServer();
    s.vaults.a = { tasks: 't1' };
    makeHub(fetchChanges);
    const qc = iq.createInstanceQueryClient();
    bind(qc, 'a');
    await flush(10);
    observe(qc, ['tasks']);
    await flush(10);
    const q = qc.getQueryCache().find({ queryKey: ['tasks'] })!;
    const interval = qc.getDefaultOptions().queries!.refetchInterval as (q: unknown) => number | false;
    expect(interval(q)).toBe(false);
  });
});
