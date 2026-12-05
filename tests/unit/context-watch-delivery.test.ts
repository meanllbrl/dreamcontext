/**
 * The Eco handoff warning must reach the agent before Claude Code auto-compacts (2026-12-05):
 *   - a nudge counts as given only once the transcript shows it delivered; a hook the harness
 *     cut at its timeout gets it again on a later hook
 *   - a compaction restarts the ladder (the drop, and the PreCompact hook's reset)
 *   - the ladder fits the window learned from this Mac's auto-compactions (~368k → 300k / 340k)
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  maybeNudge,
  readNudgeState,
  resetNudgeLadder,
  nudgeDeliveredSince,
  windowAwareLadder,
  learnCompactPoint,
  readCompactPoints,
  compactPointsPath,
  autoCompactionsIn,
  NUDGE_DELIVERY_GRACE_MS,
  SPAWN_MODEL_ENV,
  settlePendingNudge,
  provenWindow,
} from '../../src/lib/context-watch.js';
import { CONTEXT_HANDOFF_DEFAULTS, CHILD_HANDOFF_DEFAULTS } from '../../src/lib/setup-config.js';

const SES = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const MODEL = 'claude-opus-5-5';
let projectRoot: string;
let contextRoot: string;
let home: string;
let prevHome: string | undefined;
let n = 0;

beforeEach(() => {
  projectRoot = mkdtempSync(join(tmpdir(), 'dc-ctx-deliv-'));
  contextRoot = join(projectRoot, '_dream_context');
  mkdirSync(join(contextRoot, 'state'), { recursive: true });
  home = mkdtempSync(join(tmpdir(), 'dc-ctx-deliv-mac-'));
  prevHome = process.env.HOME;
  process.env.HOME = home;
  // Eco on for this scratch Mac, the shipped ladder (300k / 650k / 100k).
  mkdirSync(join(home, '.dreamcontext'), { recursive: true });
  writeFileSync(join(home, '.dreamcontext', 'agent-ui.json'), JSON.stringify({ ecoMode: true }), 'utf-8');
});

afterEach(() => {
  if (prevHome === undefined) delete process.env.HOME; else process.env.HOME = prevHome;
  rmSync(projectRoot, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true });
});

const iso = (ms: number) => new Date(ms).toISOString();
const turn = (ctx: number, ms: number) => ({ type: 'assistant', timestamp: iso(ms), message: { model: MODEL, usage: { cache_read_input_tokens: ctx } } });
const delivered = (ms: number, ctx = 301_000) => ({ type: 'attachment', timestamp: iso(ms), attachment: { type: 'hook_additional_context', content: [`[context handoff] This session is carrying ~${Math.round(ctx / 1000)}k context tokens, past the 300k handoff threshold.`] } });
const cancelled = (ms: number) => ({ type: 'attachment', timestamp: iso(ms), attachment: { type: 'hook_cancelled', hookName: 'PreToolUse:Bash', timedOut: true, timeoutMs: 5000 } });
const boundary = (pre: number, ms: number, trigger = 'auto') => ({ type: 'system', subtype: 'compact_boundary', timestamp: iso(ms), compactMetadata: { trigger, preTokens: pre } });

function transcript(records: unknown[]): string {
  const p = join(projectRoot, `t${n++}.jsonl`);
  writeFileSync(p, records.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf-8');
  return p;
}
const hook = (records: unknown[], session = SES, env: Record<string, string> = {}) => maybeNudge(contextRoot, { transcript_path: transcript(records), session_id: session }, env as never);
/** The Super's launch: the app named `--model opus` (no [1m]). */
const SUPER_ENV = { [SPAWN_MODEL_ENV]: 'opus' };

/** Move the unconfirmed nudge's write time back, as if the hook ran `ms` ago. */
function ageNudge(ms: number): void {
  const p = join(contextRoot, 'state', '.context-watch', `${SES}.json`);
  const s = JSON.parse(readFileSync(p, 'utf-8'));
  s.pending.writtenAt -= ms;
  writeFileSync(p, JSON.stringify(s), 'utf-8');
}

describe('a nudge counts as given only once delivered', () => {
  it('is written unconfirmed, and a hook cut at its timeout gets it again later', () => {
    const t0 = Date.now() - 10_000;
    expect(hook([turn(290_000, t0), turn(301_000, t0 + 1000)])).toContain('[context handoff]');
    const s = readNudgeState(contextRoot, SES);
    expect(s?.lastNudgedAt).toBe(301_000);
    expect(s?.pending).toBeTruthy();
    // The harness cut that hook: no delivery record, only the cancel. Within the grace a later
    // hook does not repeat it (another may still be in flight)…
    const cut = [turn(1, t0 - 120_000), turn(290_000, t0), turn(301_000, t0 + 1000), cancelled(t0 + 12_000), turn(305_000, t0 + 13_000)];
    expect(hook(cut)).toBeNull();
    // …past the grace it is taken back and spoken again, at the same rung.
    ageNudge(NUDGE_DELIVERY_GRACE_MS + 1000);
    const again = hook([...cut, turn(306_000, t0 + 14_000)]);
    expect(again).toContain('[context handoff]');
    expect(readNudgeState(contextRoot, SES)?.lastNudgedAt).toBe(306_000);
  });

  it('a delivered nudge is confirmed and not repeated before the next rung', () => {
    const t0 = Date.now() - 10_000;
    expect(hook([turn(301_000, t0)])).not.toBeNull();
    ageNudge(NUDGE_DELIVERY_GRACE_MS + 1000);
    const writtenAt = readNudgeState(contextRoot, SES)!.pending!.writtenAt;
    expect(hook([turn(301_000, t0), delivered(writtenAt + 300), turn(320_000, writtenAt + 5000)])).toBeNull();
    expect(readNudgeState(contextRoot, SES)?.pending).toBeUndefined();
  });

  it('reads delivery from both attachment shapes Claude Code writes', () => {
    const at = Date.now() - 5000;
    const old = turn(1, at - 60_000);
    expect(nudgeDeliveredSince([old, delivered(at + 10)], at, 301_000)).toBe(true);
    expect(nudgeDeliveredSince([old, { timestamp: iso(at + 10), attachment: { type: 'hook_success', content: '', stdout: '{"additionalContext":"[context handoff — HAND OFF NOW] This session is carrying ~341k context tokens: past 340k"}' } }], at, 341_000)).toBe(true);
    expect(nudgeDeliveredSince([old, cancelled(at + 10)], at, 301_000)).toBe(false);
    // Another nudge's text (a recall injection quoting an older one) is not this delivery.
    expect(nudgeDeliveredSince([old, delivered(at + 10, 250_000)], at, 301_000)).toBe(false);
    // A tail that does not reach back to the write cannot tell: null (the nudge stays given).
    expect(nudgeDeliveredSince([turn(1, at + 5000)], at, 301_000)).toBeNull();
  });
});

describe('a compaction restarts the ladder', () => {
  it('the drop after an auto-compaction warns the next climb again', () => {
    const t0 = Date.now() - 60_000;
    expect(hook([turn(301_000, t0)])).not.toBeNull();
    // Compacted to 35k: the ladder restarts (nothing said at 35k).
    expect(hook([turn(301_000, t0), boundary(368_000, t0 + 1000), turn(35_000, t0 + 2000)])).toBeNull();
    expect(readNudgeState(contextRoot, SES)?.lastNudgedAt).toBe(0);
    // The second climb is warned again at the first rung.
    expect(hook([boundary(368_000, t0 + 1000), turn(302_000, t0 + 3000)])).toContain('[context handoff]');
  });

  it('the PreCompact reset alone is enough, and claims its rungs afresh', () => {
    const t0 = Date.now() - 60_000;
    expect(hook([turn(301_000, t0)])).not.toBeNull();
    resetNudgeLadder(contextRoot, SES);
    expect(readNudgeState(contextRoot, SES)).toMatchObject({ lastNudgedAt: 0, gen: 1 });
    expect(hook([turn(301_000, t0 + 1000)])).not.toBeNull();
  });
});

describe('the ladder fits the window this Mac learned', () => {
  it('a ~368k compaction point gives 300k firm and 340k severe; a 1M reading keeps the ladder', () => {
    const base = { ...CONTEXT_HANDOFF_DEFAULTS, enabled: true };
    expect(windowAwareLadder(base, 200_000, [368_000])).toMatchObject({ nudgeAt: 300_000, hardAt: 340_000, remindEvery: 40_000 });
    expect(windowAwareLadder(base, 400_000, [368_000])).toEqual(base);
    expect(windowAwareLadder(base, 200_000, undefined)).toEqual(base);
    // A Super child's 250k / 400k / 50k ladder keeps its earlier first rung.
    expect(windowAwareLadder({ ...CHILD_HANDOFF_DEFAULTS, enabled: true }, 200_000, [368_000])).toMatchObject({ nudgeAt: 250_000, hardAt: 340_000, remindEvery: 50_000 });
    // Two windows learned for one model: each reading takes the one it sits in.
    expect(windowAwareLadder(base, 500_000, [368_000, 950_000])).toMatchObject({ nudgeAt: 300_000, hardAt: 650_000 });
  });

  it('learns auto compactions only, one value per window, the lower kept', () => {
    expect(autoCompactionsIn([turn(1, 0), boundary(368_275, 1), boundary(200_000, 2, 'manual')])).toEqual([{ model: MODEL, at: 368_275 }]);
    expect(learnCompactPoint(MODEL, 373_971)).toBe(true);
    expect(learnCompactPoint(MODEL, 368_275)).toBe(true);
    expect(learnCompactPoint(MODEL, 370_000)).toBe(false);
    expect(readCompactPoints()[MODEL]).toEqual([368_275]);
    expect(compactPointsPath()).toBe(join(home, '.dreamcontext', 'compact-points.json'));
  });

  /** Climb 290k → 366k in 4k steps, every nudge delivered; what was said, at which reading. */
  function climb(env: Record<string, string>): Array<[number, string]> {
    const said: Array<[number, string]> = [];
    let ms = Date.now() - 300_000;
    for (let ctx = 290_000; ctx <= 366_000; ctx += 4_000) {
      const recs: unknown[] = [turn(ctx, ms)];
      const st = readNudgeState(contextRoot, SES);
      if (st?.pending) recs.unshift(turn(1, st.pending.writtenAt - 5000), delivered(st.pending.writtenAt + 100, st.lastNudgedAt));
      const out = hook(recs, SES, env);
      if (out) said.push([ctx, out.startsWith('[context handoff — HAND OFF NOW]') ? 'severe' : 'firm']);
      ms += 1000;
    }
    return said;
  }

  it('end to end: the Super (launched without [1m]) with a learned 368k window warns at 300k, then HAND OFF NOW at 340k, both before 368k', () => {
    const t0 = Date.now() - 600_000;
    // A past session's auto-compaction, seen in a tail, teaches the window.
    hook([turn(368_000, t0), boundary(368_000, t0 + 1)], '11111111-2222-3333-4444-555555555555');
    expect(climb(SUPER_ENV)).toEqual([[302_000, 'firm'], [342_000, 'severe']]);
  });

  it('a session whose window is not proven (the owner\'s opus[1m] default, a terminal) keeps today\'s ladder at 340k', () => {
    learnCompactPoint(MODEL, 368_000);
    expect(provenWindow(null, MODEL, {})).toBeUndefined();
    expect(provenWindow(null, MODEL, { [SPAWN_MODEL_ENV]: 'opus[1m]' })).toBeUndefined();
    expect(provenWindow(null, MODEL, SUPER_ENV)).toEqual([368_000]);
    expect(climb({})).toEqual([[302_000, 'firm']]);
  });

  it('a session\'s own auto-compaction proves its window, with no launch model', () => {
    const t0 = Date.now() - 600_000;
    // Its own compaction at 368k, seen in its tail: kept on its ladder, then the climb.
    expect(hook([turn(368_000, t0), boundary(368_000, t0 + 1), turn(35_000, t0 + 2)])).toBeNull();
    expect(readNudgeState(contextRoot, SES)?.windowAt).toBe(368_000);
    expect(climb({})).toEqual([[302_000, 'firm'], [342_000, 'severe']]);
  });

  it('the PreCompact reset keeps an auto compaction\'s size as the window', () => {
    resetNudgeLadder(contextRoot, SES, 366_000);
    expect(readNudgeState(contextRoot, SES)).toMatchObject({ lastNudgedAt: 0, windowAt: 366_000 });
  });
});

describe('parallel hooks settling one pending nudge', () => {
  it('a late settler never writes over a nudge spoken since', () => {
    const t0 = Date.now() - 600_000;
    expect(hook([turn(301_000, t0)])).not.toBeNull();
    const stale = readNudgeState(contextRoot, SES)!;
    const seen = [turn(1, stale.pending!.writtenAt - 5000), delivered(stale.pending!.writtenAt + 100)];
    // Hook A settles it and speaks the next rung (pending again)…
    expect(settlePendingNudge(contextRoot, SES, stale, seen)?.pending).toBeUndefined();
    expect(hook([...seen, turn(402_000, Date.now())])).not.toBeNull();
    const spoken = readNudgeState(contextRoot, SES)!;
    expect(spoken.lastNudgedAt).toBe(402_000);
    // …hook B, holding the stale state, reads the disk instead of writing over it.
    expect(settlePendingNudge(contextRoot, SES, stale, seen)).toEqual(spoken);
    expect(readNudgeState(contextRoot, SES)).toEqual(spoken);
  });
});
