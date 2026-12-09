/**
 * The recall worker's query line (src/server/recall-worker/lane.ts): a burst of short queries runs
 * one at a time in arrival order, a query whose caller stopped waiting is never computed, and one
 * that cannot answer in time at the usual pace is refused at once. Synthetic timings only.
 */
import { describe, expect, it } from 'vitest';
import { createQueryLane } from '../../src/server/recall-worker/lane.js';
import { QUEUED_RECALL_OPS } from '../../src/server/recall-worker/protocol.js';

/** A fake clock the runs advance; each run "takes" `ms` of it. */
function rig() {
  let t = 1_000_000;
  const log: string[] = [];
  const lane = createQueryLane(() => t);
  const job = (name: string, ms: number) => async () => { log.push(`start ${name}`); await Promise.resolve(); t += ms; log.push(`end ${name}`); };
  const no = (name: string) => async () => { log.push(`refuse ${name}`); };
  const settle = async () => { for (let i = 0; i < 50; i++) await Promise.resolve(); };
  return { lane, log, job, no, settle, now: () => t };
}

describe('recall worker query line', () => {
  it('runs a burst one at a time, in arrival order', async () => {
    const r = rig();
    for (const n of ['a', 'b', 'c']) r.lane.submit(null, r.job(n, 100), r.no(n));
    await r.settle();
    expect(r.log).toEqual(['start a', 'end a', 'start b', 'end b', 'start c', 'end c']);
  });

  it('never computes a query whose caller stopped waiting', async () => {
    const r = rig();
    r.lane.submit(null, r.job('cold', 6000), r.no('cold'));
    r.lane.submit(r.now() + 5000, r.job('late', 100), r.no('late'));
    await r.settle();
    expect(r.log).toEqual(['start cold', 'end cold', 'refuse late']);
  });

  it('learns the pace from warm runs only, then refuses at once what cannot answer in time', async () => {
    const r = rig();
    r.lane.submit(null, r.job('cold', 9000), r.no('cold'));
    await r.settle();
    expect(r.lane.pace()).toBeNull();
    r.lane.submit(null, r.job('w1', 2000), r.no('w1'));
    await r.settle();
    expect(r.lane.pace()).toBe(2000);
    r.log.length = 0;
    // Five arrive together with 5 s left: two fit (2 s + 2 s), the third would end at 6 s.
    const deadline = r.now() + 5000;
    for (const n of ['p1', 'p2', 'p3', 'p4', 'p5']) r.lane.submit(deadline, r.job(n, 2000), r.no(n));
    expect(r.log).toEqual(['refuse p3', 'refuse p4', 'refuse p5']);
    await r.settle();
    expect(r.log.slice(3)).toEqual(['start p1', 'end p1', 'start p2', 'end p2']);
  });

  it('never refuses a query with nothing ahead of it, however slow the pace', async () => {
    const r = rig();
    r.lane.submit(null, r.job('cold', 100), r.no('cold'));
    r.lane.submit(null, r.job('slow', 60_000), r.no('slow'));
    await r.settle();
    expect(r.lane.pace()).toBe(60_000);
    r.lane.submit(r.now() + 5000, r.job('lone', 100), r.no('lone'));
    await r.settle();
    expect(r.log.slice(-2)).toEqual(['start lone', 'end lone']);
  });

  it('a failing run does not stop the line', async () => {
    const r = rig();
    r.lane.submit(null, async () => { throw new Error('boom'); }, r.no('x'));
    r.lane.submit(null, r.job('next', 10), r.no('next'));
    await r.settle();
    expect(r.log).toEqual(['start next', 'end next']);
  });

  it('lines up the short queries only; index builds and downloads keep running beside them', () => {
    expect([...QUEUED_RECALL_OPS].sort()).toEqual(['embedQuery', 'nanoEmbedQuery', 'promptRecall', 'queryRecall', 'search', 'shortlist', 'teamFit']);
    for (const long of ['indexBuild', 'modelDownload', 'compressImage', 'embedPassages']) expect(QUEUED_RECALL_OPS.has(long as never)).toBe(false);
  });
});
