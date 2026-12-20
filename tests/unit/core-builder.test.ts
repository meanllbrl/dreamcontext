/**
 * The always-known core (plan hafiza-yeni-yon D13, C8; criteria 1-2): built to fit, never over its
 * budget on a large brain or a small one; zero records gives the prose alone; Claude and Codex render
 * the same core; a teammate never sees another person's records or alerts.
 */
import { mkdirSync as mkdirForMark } from 'node:fs';
import { join as joinForMark } from 'node:path';
import { writeMemoryV2Mark } from '../../src/lib/memory-version.js';
import { rmSync as rmForMark } from 'node:fs';

/** This suite expects the new memory (plan hafiza-v2-ayar): its brain carries the V2 mark. */
function markMemoryV2(contextRoot: string): void {
  mkdirForMark(joinForMark(contextRoot, 'core'), { recursive: true });
  writeMemoryV2Mark(contextRoot, { by: 'test' });
}
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { buildCore, alertAccess, moreAlertsLine, CORE_ALERT_SHARE, CORE_BUDGET_TOKENS, CORE_HEADER } from '../../src/lib/core-builder.js';
import { mayActOnAlert } from '../../src/lib/memory-place.js';
import { foldRecords, resetRecordsMemo, type RecordEvent, type RecordKind } from '../../src/lib/records-store.js';
import { estimateTokens } from '../../src/lib/snapshot-budget.js';
import { measureSnapshot } from '../../src/cli/commands/snapshot.js';
import { setHookTool } from '../../src/lib/hook-tool.js';
import { readCoreServedIds } from '../../src/lib/core-served.js';
import { bulletId, splitBullets } from '../../src/lib/memory-record.js';

let n = 0;
function write(id: string, kind: RecordKind, text: string, o: Partial<RecordEvent> = {}): RecordEvent {
  n += 1;
  return { eid: `e-${String(n).padStart(6, '0')}`, id, ev: 'write', at: o.at ?? new Date(Date.UTC(2026, 11, 1, 0, n % 60, n % 60)).toISOString(), by: 'agent', kind, text, ...o };
}

/** A brain shaped like a large one: many facts, values and decisions, long texts, alerts and checks. */
function largeFold() {
  const evs: RecordEvent[] = [];
  for (let i = 0; i < 1500; i++) {
    const kind: RecordKind = i % 3 === 0 ? 'decision' : i % 3 === 1 ? 'value' : 'fact';
    evs.push(write(`r-big${i}`, kind, `Subject number ${i} of the product: ${'a long explanation of why this holds '.repeat(1 + (i % 7))}`, { confidence: (i % 10) / 10 }));
  }
  for (let i = 0; i < 40; i++) evs.push(write(`alert:check:x${i}:2026-12-01`, 'alert', `Something sleep found, number ${i}, needs an answer`, { alert: { for: 'person:ada' } }));
  for (let i = 0; i < 20; i++) evs.push(write(`check:c${i}`, 'check', `During sleep look at thing ${i}`, { every: '3d' }));
  return foldRecords(evs);
}

function smallFold() {
  return foldRecords([
    write('r-trig', 'value', 'Sleep trigger: 100', { confidence: 0.9 }),
    write('r-dec', 'decision', 'One coordinator replaces the four sleep helpers'),
    write('r-fact', 'fact', 'The bench replays history instead of running agents'),
  ]);
}

describe('buildCore: never over budget', () => {
  for (const budget of [CORE_BUDGET_TOKENS, 400, 120, 30, 5, 0]) {
    it(`a large brain at ${budget} tokens`, () => {
      const { text, ids } = buildCore(largeFold(), budget, 'interactive', 'ada', {
        prose: { identity: 'We build a memory for agents', product: 'dreamcontext', whatMatters: ['Less tokens, better sleep'], objectives: ['Ship the new memory'], rules: ['Never ask the owner in sleep'] },
      });
      expect(estimateTokens(text)).toBeLessThanOrEqual(budget);
      for (const id of ids) expect(text).toContain(`\`${id}\``);
      expect(ids.some((id) => id.startsWith('check:'))).toBe(false);
    });
    it(`a small brain at ${budget} tokens`, () => {
      const { text } = buildCore(smallFold(), budget, 'interactive', null);
      expect(estimateTokens(text)).toBeLessThanOrEqual(budget);
    });
  }

  it('a small brain fits whole and shows every id', () => {
    const { text, ids } = buildCore(smallFold(), CORE_BUDGET_TOKENS, 'interactive', null);
    expect(text.startsWith(CORE_HEADER)).toBe(true);
    expect(new Set(ids)).toEqual(new Set(['r-trig', 'r-dec', 'r-fact']));
    // Confidence first.
    expect(text.indexOf('r-trig')).toBeLessThan(text.indexOf('r-dec'));
  });

  it('is deterministic', () => {
    const f = largeFold();
    const a = buildCore(f, 600, 'interactive', 'ada');
    expect(buildCore(f, 600, 'interactive', 'ada')).toEqual(a);
    // Whatever order the lines arrived in (a union merge).
    expect(buildCore(foldRecords([...f.events].reverse()), 600, 'interactive', 'ada')).toEqual(a);
  });

  it('importance order: prose before alerts before records', () => {
    const { text } = buildCore(largeFold(), CORE_BUDGET_TOKENS, 'interactive', 'ada', { prose: { identity: 'We build a memory for agents' } });
    const who = text.indexOf('Who we are');
    const alert = text.indexOf('alert:check:x');
    const rec = text.indexOf('`r-big');
    expect(who).toBeGreaterThan(-1);
    expect(alert).toBeGreaterThan(who);
    if (rec > -1) expect(rec).toBeGreaterThan(alert);
  });

  it('superseded records and checks are never in the core', () => {
    const fold = foldRecords([
      write('r-old', 'value', 'Sleep trigger: 60', { at: '2026-12-01T00:00:00.000Z' }),
      write('r-new', 'value', 'Sleep trigger: 100', { at: '2026-12-02T00:00:00.000Z', supersedes: 'r-old', because: 'fewer sleeps' }),
      write('check:a', 'check', 'Look at paywall impact', { every: '3d' }),
    ]);
    const { text, ids } = buildCore(fold, CORE_BUDGET_TOKENS, 'interactive', null);
    expect(ids).toEqual(['r-new']);
    expect(text).not.toContain('Sleep trigger: 60');
  });
});

describe('buildCore: zero records', () => {
  it('gives identity and product from prose', () => {
    const { text, ids } = buildCore(foldRecords([]), CORE_BUDGET_TOKENS, 'interactive', null, { prose: { identity: 'A memory for coding agents', product: 'dreamcontext CLI and app' } });
    expect(text).toContain('- Who we are: A memory for coding agents');
    expect(text).toContain('- Product: dreamcontext CLI and app');
    expect(ids).toEqual([]);
  });
  it('is empty with no prose', () => {
    expect(buildCore(null, CORE_BUDGET_TOKENS, 'interactive', null)).toEqual({ text: '', ids: [], lines: [], didNotFit: 0 });
  });
});

describe('buildCore: person scope and alerts', () => {
  const fold = () => foldRecords([
    write('r-proj', 'fact', 'The project ships from main'),
    write('r-ada', 'fact', 'Ada prefers short replies', { scope: 'person:ada' }),
    write('r-bob', 'fact', 'Bob reviews on Fridays', { scope: 'person:bob' }),
    write('alert:held-closes', 'alert', 'Three tasks wait for your close', { alert: { for: 'person:ada' } }),
    write('alert:bob1', 'alert', 'Bob, a check found a drift', { alert: { for: 'person:bob' } }),
    write('alert:agents1', 'alert', 'A prose conflict is left for any agent', { alert: { for: 'agents' } }),
  ]);

  it('a teammate sees neither the owner\'s person records nor his alerts', () => {
    const { text, ids } = buildCore(fold(), CORE_BUDGET_TOKENS, 'interactive', 'bob', { ownerSlug: 'ada' });
    expect(ids).not.toContain('r-ada');
    expect(ids).not.toContain('alert:held-closes');
    expect(text).not.toContain('Ada prefers');
    expect(ids).toEqual(expect.arrayContaining(['r-proj', 'r-bob', 'alert:bob1', 'alert:agents1']));
  });

  it('the owner\'s interactive session may act; his child only reads', () => {
    const own = buildCore(fold(), CORE_BUDGET_TOKENS, 'interactive', 'ada', { ownerSlug: 'ada' });
    expect(own.text).toContain('dreamcontext memory resolve <id>');
    expect(own.text).toMatch(/`alert:held-closes` Three tasks wait for your close\n/);
    const child = buildCore(fold(), CORE_BUDGET_TOKENS, 'child', 'ada', { ownerSlug: 'ada' });
    expect(child.ids).toContain('alert:held-closes');
    expect(child.text).toContain('`alert:held-closes` Three tasks wait for your close (read only here)');
  });

  it('a closed gate shows the owner\'s alert read only, with the hint', () => {
    const { text, ids } = buildCore(fold(), CORE_BUDGET_TOKENS, 'interactive', null, { ownerSlug: 'ada', closedGateHint: 'Bind this Mac: `dreamcontext people whoami --set <slug>`.' });
    expect(ids).toContain('alert:held-closes');
    expect(ids).not.toContain('alert:bob1');
    expect(text).toContain('`alert:held-closes` Three tasks wait for your close (read only here)');
    expect(text).toContain('Bind this Mac');
  });

  it('no roster: every interactive session is the owner\'s', () => {
    const access = alertAccess({ alert: { for: 'person:owner' } }, 'interactive', null, { rosterless: true });
    expect(access).toBe('act');
    expect(alertAccess({ alert: { for: 'person:owner' } }, 'automation', null, { rosterless: true })).toBe('read');
  });

  it('an alert raised in another live session is not opened again; this session keeps its own', () => {
    const now = new Date('2026-12-15T10:00:00.000Z');
    const evs = [
      write('alert:a', 'alert', 'Answer me', { alert: { for: 'person:ada' }, at: '2026-12-15T09:00:00.000Z' }),
      { eid: 'e-raise', id: 'alert:a', ev: 'raise', at: '2026-12-15T09:50:00.000Z', by: 'person:ada', session: 's-other' } as RecordEvent,
    ];
    expect(buildCore(foldRecords(evs), CORE_BUDGET_TOKENS, 'interactive', 'ada', { now, sessionId: 's-mine' }).ids).not.toContain('alert:a');
    expect(buildCore(foldRecords(evs), CORE_BUDGET_TOKENS, 'interactive', 'ada', { now, sessionId: 's-other' }).ids).toContain('alert:a');
    // The lease ended (30 min by time): shown again.
    expect(buildCore(foldRecords(evs), CORE_BUDGET_TOKENS, 'interactive', 'ada', { now: new Date('2026-12-15T11:00:00.000Z'), sessionId: 's-mine' }).ids).toContain('alert:a');
  });

  it('a resolved alert is gone', () => {
    const evs = [
      write('alert:r', 'alert', 'Answered already', { alert: { for: 'agents' } }),
      { eid: 'e-zz-res', id: 'alert:r', ev: 'resolve', at: '2026-12-14T00:00:00.000Z', by: 'agent' } as RecordEvent,
    ];
    expect(buildCore(foldRecords(evs), CORE_BUDGET_TOKENS, 'interactive', null).ids).not.toContain('alert:r');
  });
});

describe('class owner-alert-addressing: person:owner is the roster\'s owner, as mayActOnAlert reads it', () => {
  // Written while the brain had no roster (alertAddressee gives person:owner), read after one appeared.
  const fold = () => foldRecords([
    write('alert:held-closes', 'alert', 'Three tasks wait for your close', { alert: { for: 'person:owner' } }),
    write('r-p', 'fact', 'The project ships from main'),
  ]);

  it('the owner\'s own session sees it and may act once a roster names him', () => {
    expect(alertAccess({ alert: { for: 'person:owner' } }, 'interactive', 'mehmet', { ownerSlug: 'mehmet' })).toBe('act');
    const { text, ids } = buildCore(fold(), CORE_BUDGET_TOKENS, 'interactive', 'mehmet', { ownerSlug: 'mehmet' });
    expect(ids).toContain('alert:held-closes');
    expect(text).not.toContain('(read only here)');
  });
  it('his child reads it; a teammate never sees it', () => {
    expect(alertAccess({ alert: { for: 'person:owner' } }, 'child', 'mehmet', { ownerSlug: 'mehmet' })).toBe('read');
    expect(alertAccess({ alert: { for: 'person:owner' } }, 'interactive', 'zeynep', { ownerSlug: 'mehmet' })).toBe('none');
    expect(buildCore(fold(), CORE_BUDGET_TOKENS, 'interactive', 'zeynep', { ownerSlug: 'mehmet' }).ids).not.toContain('alert:held-closes');
  });
  it('a closed gate reads it with the hint; no single owner lets any gated person answer (mayActOnAlert)', () => {
    expect(alertAccess({ alert: { for: 'person:owner' } }, 'interactive', null, { ownerSlug: 'mehmet' })).toBe('read');
    const closed = buildCore(fold(), CORE_BUDGET_TOKENS, 'interactive', null, { ownerSlug: 'mehmet' });
    expect(closed.ids).toContain('alert:held-closes');
    expect(closed.text).toContain('people whoami --set');
    expect(alertAccess({ alert: { for: 'person:owner' } }, 'interactive', 'zeynep', { ownerSlug: null })).toBe('act');
  });
  it('agrees with mayActOnAlert on every case it decides', () => {
    const cases: Array<[string, string | null, string | null, boolean]> = [
      ['person:owner', 'mehmet', 'mehmet', false], ['person:owner', 'zeynep', 'mehmet', false], ['person:mehmet', 'mehmet', 'mehmet', false],
      ['person:owner', null, null, true], ['person:bob', null, null, true], ['agents', 'zeynep', 'mehmet', false],
    ];
    for (const [target, gate, owner, rosterless] of cases) {
      for (const interactive of [true, false]) {
        const ok = mayActOnAlert(target, { interactive, why: 'x' }, { roster: !rosterless, gate, ownerSlug: owner, closedHint: null }).ok;
        const access = alertAccess({ alert: { for: target } }, interactive ? 'interactive' : 'automation', gate, { ownerSlug: owner, rosterless });
        expect(access === 'act', `${target} ${gate} ${owner} ${rosterless} ${interactive}`).toBe(ok);
      }
    }
  });
});

describe('class alerts-starve-core: alerts keep a bounded share, records keep theirs', () => {
  const fold = (alerts: number, records: number) => {
    const evs: RecordEvent[] = [];
    for (let i = 0; i < records; i++) evs.push(write(`r-k${i}`, 'fact', `Fact number ${i} that the core should keep: ${'detail '.repeat(20)}`));
    for (let i = 0; i < alerts; i++) {
      evs.push(write(`alert:ready:${String(i).padStart(3, '0')}`, 'alert', `Ready to close: task ${i}. ${'evidence of done work '.repeat(12)}`, { alert: { for: 'person:owner' }, at: new Date(Date.UTC(2026, 11, 1) + i * 60_000).toISOString() }));
    }
    return foldRecords(evs);
  };

  for (const count of [12, 200]) {
    it(`${count} open alerts leave records in the core and count the rest`, () => {
      const { text, ids } = buildCore(fold(count, 40), CORE_BUDGET_TOKENS, 'interactive', null, { rosterless: true });
      expect(estimateTokens(text)).toBeLessThanOrEqual(CORE_BUDGET_TOKENS);
      const shownAlerts = ids.filter((id) => id.startsWith('alert:'));
      const shownRecords = ids.filter((id) => id.startsWith('r-'));
      expect(shownRecords.length).toBeGreaterThan(0);
      expect(shownAlerts.length).toBeGreaterThan(0);
      expect(shownAlerts.length).toBeLessThan(count);
      expect(text).toContain(moreAlertsLine(count - shownAlerts.length));
      // Every alert line together stays inside the share.
      const alertChars = text.split('\n').filter((l) => l.startsWith('- `alert:') || l.includes('more open alert') || l.startsWith('Open alerts')).reduce((n, l) => n + l.length + 1, 0);
      expect(alertChars).toBeLessThanOrEqual(Math.floor(CORE_BUDGET_TOKENS * 4 * CORE_ALERT_SHARE));
      // Oldest first: the first ones written are the ones shown.
      expect(shownAlerts[0]).toBe('alert:ready:000');
      // An alert past the share is counted, never named, and not in the ids recall skips.
      expect(ids).not.toContain(`alert:ready:${String(count - 1).padStart(3, '0')}`);
    });
  }

  it('a few alerts are all shown, with no count line', () => {
    const { text, ids } = buildCore(fold(2, 5), CORE_BUDGET_TOKENS, 'interactive', null, { rosterless: true });
    expect(ids.filter((id) => id.startsWith('alert:'))).toHaveLength(2);
    expect(text).not.toContain('more open alert');
  });
});

describe('the snapshot renders the core first and writes what it carried', () => {
  const saved: Record<string, string | undefined> = {};
  let home: string;
  let base: string;
  let ctx: string;

  beforeEach(() => {
    for (const k of ['HOME', 'DREAMCONTEXT_DRIFT_CHECK', 'DREAMCONTEXT_SNAPSHOT_BUDGET', 'DREAMCONTEXT_AUTOMATION_RUN', 'DREAMCONTEXT_AUTOMATION_SLUG', 'DREAMCONTEXT_SPAWNED', 'DREAMCONTEXT_AUTO_SLEEP']) saved[k] = process.env[k];
    home = mkdtempSync(join(tmpdir(), 'dc-core-home-'));
    base = mkdtempSync(join(tmpdir(), 'dc-core-vault-'));
    process.env.HOME = home;
    process.env.DREAMCONTEXT_DRIFT_CHECK = '0';
    for (const k of ['DREAMCONTEXT_SNAPSHOT_BUDGET', 'DREAMCONTEXT_AUTOMATION_RUN', 'DREAMCONTEXT_AUTOMATION_SLUG', 'DREAMCONTEXT_SPAWNED', 'DREAMCONTEXT_AUTO_SLEEP']) delete process.env[k];
    ctx = join(base, '_dream_context');
    mkdirSync(join(ctx, 'core'), { recursive: true });
    markMemoryV2(ctx);
    mkdirSync(join(ctx, 'state'), { recursive: true });
    mkdirSync(join(ctx, 'knowledge'), { recursive: true });
    writeFileSync(join(ctx, 'core', '0.soul.md'), '# Soul\n\n- We build a memory for agents.\n');
    writeFileSync(join(ctx, 'core', '2.memory.md'), '# Memory\n\n## Technical Decisions\n\n- Sleep trigger is 60 for now.\n- Recall uses one Haiku call.\n');
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-15T12:00:00.000Z'));
    setHookTool(null);
    resetRecordsMemo();
  });
  afterEach(() => {
    vi.useRealTimers();
    setHookTool(null);
    resetRecordsMemo();
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    rmSync(home, { recursive: true, force: true });
    rmSync(base, { recursive: true, force: true });
  });

  const coreOf = (text: string): string => {
    const at = text.indexOf(CORE_HEADER.trim());
    if (at < 0) return '';
    const next = text.indexOf('\n## ', at + 3);
    return next < 0 ? text.slice(at) : text.slice(at, next);
  };

  it('no record store: no core section and no core-served file', () => {
    const { text } = measureSnapshot(ctx, { sessionId: 'sess-none' });
    expect(text).not.toContain(CORE_HEADER.trim());
    expect(existsSync(join(home, '.dreamcontext', 'core-served', 'sess-none.json'))).toBe(false);
  });

  it('Claude and Codex render the same core, before the soul, and write the same ids', () => {
    const lines = [
      write('r-trig', 'value', 'Sleep trigger: 100', { confidence: 0.9 }),
      write('alert:agents1', 'alert', 'A prose conflict is left for any agent', { alert: { for: 'agents' } }),
    ].map((e) => `${JSON.stringify(e)}\n`).join('');
    writeFileSync(join(ctx, 'core', 'records.jsonl'), lines);

    const claude = measureSnapshot(ctx, { sessionId: 'sess-claude' }).text;
    setHookTool('codex');
    resetRecordsMemo();
    const codex = measureSnapshot(ctx, { sessionId: 'sess-codex' }).text;

    const a = coreOf(claude);
    expect(a).toContain('`r-trig` Sleep trigger: 100');
    expect(a).toBe(coreOf(codex));
    expect(claude.indexOf(CORE_HEADER.trim())).toBeLessThan(claude.indexOf('## Soul'));

    expect([...readCoreServedIds('sess-claude', home)].sort()).toEqual(['alert:agents1', 'r-trig']);
    expect([...readCoreServedIds('sess-codex', home)].sort()).toEqual(['alert:agents1', 'r-trig']);
    // Nothing of the core is ever written into the tracked AGENTS.md.
    expect(existsSync(join(base, 'AGENTS.md'))).toBe(false);
  });

  it('memory V1 (no mark, plan hafiza-v2-ayar): no core section and no core-served file, records or not', () => {
    rmForMark(join(ctx, 'core', 'memory.json'));
    writeFileSync(join(ctx, 'core', 'records.jsonl'), `${JSON.stringify(write('r-v1', 'fact', 'Something true'))}\n`);
    const { text } = measureSnapshot(ctx, { sessionId: 'sess-v1' });
    expect(text).not.toContain(CORE_HEADER.trim());
    expect(existsSync(join(home, '.dreamcontext', 'core-served', 'sess-v1.json'))).toBe(false);
  });

  it('a measuring render (fireTriggers false) writes no core-served file', () => {
    writeFileSync(join(ctx, 'core', 'records.jsonl'), `${JSON.stringify(write('r-x', 'fact', 'Something true'))}\n`);
    measureSnapshot(ctx, { sessionId: 'sess-doctor', fireTriggers: false });
    expect(existsSync(join(home, '.dreamcontext', 'core-served', 'sess-doctor.json'))).toBe(false);
  });

  it('a spawned run sees a person alert read only', () => {
    writeFileSync(join(ctx, 'core', 'records.jsonl'), `${JSON.stringify(write('alert:p', 'alert', 'Owner, please answer', { alert: { for: 'person:owner' } }))}\n`);
    process.env.DREAMCONTEXT_AUTOMATION_RUN = 'run-1';
    const core = coreOf(measureSnapshot(ctx, { sessionId: 'sess-auto' }).text);
    expect(core).toContain('`alert:p` Owner, please answer (read only here)');
  });

  it('a 2.memory.md bullet a record replaced is not rendered beside its successor', () => {
    const memory = readFileSync(join(ctx, 'core', '2.memory.md'), 'utf-8');
    expect(memory).toContain('Sleep trigger is 60');
    // The bullet's id as the index derives it.
    const b = splitBullets(memory).find((x) => x.text.startsWith('Sleep trigger is 60'))!;
    const bid = bulletId('core/2.memory.md', b.heading, b.lead, b.ordinal);
    writeFileSync(join(ctx, 'core', 'records.jsonl'), `${JSON.stringify(write('r-t100', 'value', 'Sleep trigger: 100', { supersedes: bid, because: 'fewer sleeps' }))}\n`);
    const text = measureSnapshot(ctx, { sessionId: 'sess-mem' }).text;
    expect(text).toContain('Sleep trigger: 100');
    expect(text).not.toContain('Sleep trigger is 60');
    expect(text).toContain('Recall uses one Haiku call.');
  });
});
