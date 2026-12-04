/**
 * The machine facts the Super Agent reads must be true and must not mislead (field, Tilki
 * 2026-10-21): `claudeSessions` showed 0 while `claude` processes ran (a 60 s memo read before
 * the first chats spawned) and its meaning was unclear; "light mode is on" was shown as a hold
 * the owner must switch off; disk cleanup was offered for a RAM/swap squeeze.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  CLAUDE_SESSIONS_MEANS, LIGHT_LOW_BATTERY_PERCENT, LIGHT_LOW_MEMORY_GB, countClaudeSessions, lightModeNote, lightModeNow,
  lightModeState, machineNotes, machineRoom, readCapacityFacts, readCapacityFactsForState, readClaudeSessionsNow,
  resetCapacityForTests, setCapacityFactsForTests, setPowerFactsForTests, type CapacityDeps, type CapacityFacts,
} from '../../src/lib/super/capacity.js';
import { computeLightMode, LOW_BATTERY_PERCENT, LOW_MEMORY_GB } from '../../dashboard/src/lib/lightMode.js';

const GB = 1024 ** 3;
const ROOT = join(__dirname, '..', '..');

describe('claudeSessions counts processes, and says so', () => {
  const base: CapacityDeps = {
    platform: 'darwin', vmStat: async () => 'nope', freeMem: () => 4 * GB,
    statfs: async () => ({ bavail: 0, bsize: 4096 }), loadavg: () => [1], worktreeRoot: '/', now: () => 1,
  };

  it('counts every claude process of every project and the Super itself; a starting child has none', () => {
    // 8 chats still `starting` spawned nothing; the Super and two app chats and a terminal tab did.
    const ps = ['/sbin/launchd', 'claude', 'claude', '/Users/x/.local/bin/claude', 'claude', '/Applications/Claude.app/Contents/Helpers/chrome-native-host', 'node'].join('\n');
    expect(countClaudeSessions(ps)).toBe(4);
    expect(CLAUDE_SESSIONS_MEANS).toMatch(/processes named claude/);
    expect(CLAUDE_SESSIONS_MEANS).toMatch(/every project/);
    expect(CLAUDE_SESSIONS_MEANS).toMatch(/starting, parked or ended has none/);
    expect(CLAUDE_SESSIONS_MEANS).toMatch(/not the number of children/);
  });

  it('the state reading is fresh: a memoized 0 from before the chats spawned does not survive', async () => {
    resetCapacityForTests();
    let procs = '';
    const deps: CapacityDeps = { ...base, psComm: async () => procs };
    expect((await readCapacityFacts(deps)).claudeSessions).toBe(0); // the memo now holds 0 for 60 s
    procs = 'claude\nclaude\n';
    expect((await readCapacityFacts(deps)).claudeSessions).toBe(0); // the stale memo (what the field showed)
    expect(await readClaudeSessionsNow(deps)).toBe(2); // the fresh read the state route uses
    expect((await readCapacityFactsForState(deps)).claudeSessions).toBe(2); // what super state shows
    expect(await readClaudeSessionsNow({ psComm: async () => { throw new Error('ps failed'); } })).toBeNull();
    resetCapacityForTests();
  });

  it('readCapacityFactsForState keeps the override intact (tests never run ps)', async () => {
    const facts: CapacityFacts = { availMemGb: 9, diskFreeGb: 80, load1: 1, totalMemGb: 16, swapUsedGb: 1, swapTotalGb: 4, claudeSessions: 7 };
    setCapacityFactsForTests(facts);
    expect((await readCapacityFactsForState()).claudeSessions).toBe(7);
  });
});

describe('light mode: why it is on, what ends it, and that nothing needs closing', () => {
  const sixteen = { totalMemGb: 16 };
  it('mirrors the app\'s rule on a grid (drift test against dashboard computeLightMode)', () => {
    expect([LIGHT_LOW_MEMORY_GB, LIGHT_LOW_BATTERY_PERCENT]).toEqual([LOW_MEMORY_GB, LOW_BATTERY_PERCENT]);
    for (const setting of ['auto', 'on', 'off'] as const) {
      for (const totalMemGb of [8, 8.5, 8.6, 16]) {
        for (const onBattery of [null, false, true]) {
          for (const batteryPercent of [null, 15, 20, 21]) {
            for (const lowPowerMode of [null, false, true]) {
              const power = { onBattery, batteryPercent, lowPowerMode };
              const server = lightModeState(setting, { totalMemGb }, power);
              const app = computeLightMode(setting, { totalMemGb, ...power });
              expect({ on: server.on, reason: server.reason }).toEqual(app);
            }
          }
        }
      }
    }
  });

  it('Tilki\'s Mac (16 GB, Auto, plugged in or charged) is not in light mode; on battery at 18 % it is, because of the battery', () => {
    expect(lightModeState('auto', sixteen, { onBattery: false, batteryPercent: 90, lowPowerMode: false }).on).toBe(false);
    const l = lightModeState('auto', sixteen, { onBattery: true, batteryPercent: 18, lowPowerMode: false });
    expect(l).toMatchObject({ on: true, reason: 'battery', batteryPercent: 18, setting: 'auto' });
    const note = lightModeNote(l);
    expect(note).toMatch(/Auto turned it on/);
    expect(note).toMatch(/battery at 18 %/);
    expect(note).toMatch(/turns itself off when the Mac is plugged in or charged/);
  });

  it('every reason names its cause and what ends it, holds nothing, and asks the owner for nothing', () => {
    const cases = [
      lightModeState('on', sixteen),
      lightModeState('auto', { totalMemGb: 8 }),
      lightModeState('auto', sixteen, { lowPowerMode: true }),
      lightModeState('auto', sixteen, { onBattery: true, batteryPercent: 12 }),
    ];
    expect(cases.map((c) => c.reason)).toEqual(['setting', 'ram', 'low-power', 'battery']);
    for (const c of cases) {
      const note = lightModeNote(c);
      expect(note).toMatch(/^light mode is on \(/);
      expect(note).toMatch(/holds no job and nothing needs switching off/);
      expect(note).not.toMatch(/\b(please|ask the owner|tell the owner|close|quit|disable|turn it off)\b/i);
    }
    expect(lightModeNote(cases[0])).toMatch(/Settings → Performance is set to On/);
    expect(lightModeNote(cases[1])).toMatch(/16|8 GB RAM/);
    expect(lightModeNote(cases[2])).toMatch(/Low Power Mode/);
  });

  it('lightModeNow reads the power facts only when Auto could still turn light mode on by them', async () => {
    const home = mkdtempSync(join(tmpdir(), 'super-pool-'));
    mkdirSync(join(home, '.dreamcontext'), { recursive: true });
    let reads = 0;
    const power = async () => { reads += 1; return { onBattery: true, batteryPercent: 10, lowPowerMode: false }; };
    try {
      // The test override is on (isolate-spawn-env): no pmset, the injected test power answers.
      setPowerFactsForTests({ onBattery: true, batteryPercent: 10, lowPowerMode: false });
      expect((await lightModeNow(sixteen, power, home)).reason).toBe('battery');
      writeFileSync(join(home, '.dreamcontext', 'agent-ui.json'), JSON.stringify({ lightMode: 'off' }));
      expect((await lightModeNow(sixteen, power, home)).on).toBe(false);
      writeFileSync(join(home, '.dreamcontext', 'agent-ui.json'), JSON.stringify({ lightMode: 'on' }));
      expect((await lightModeNow(sixteen, power, home)).reason).toBe('setting');
      expect(reads).toBe(0);
    } finally { setPowerFactsForTests(null); rmSync(home, { recursive: true, force: true }); }
  });
});

describe('a stalled power read cannot stall super state', () => {
  it('Auto answers without power facts after the wait, and a failing read does the same', async () => {
    const home = mkdtempSync(join(tmpdir(), 'super-pool-'));
    setCapacityFactsForTests(null); // production path: the real race, no test override
    try {
      const t0 = Date.now();
      const stalled = await lightModeNow({ totalMemGb: 16 }, () => new Promise(() => {}), home, 40);
      expect(stalled).toMatchObject({ on: false, reason: null, setting: 'auto' });
      expect(Date.now() - t0).toBeLessThan(1_000);
      expect((await lightModeNow({ totalMemGb: 16 }, async () => { throw new Error('pmset'); }, home, 40)).on).toBe(false);
      const quick = await lightModeNow({ totalMemGb: 16 }, async () => ({ onBattery: true, batteryPercent: 9 }), home, 1_000);
      expect(quick.reason).toBe('battery');
    } finally {
      setCapacityFactsForTests({ availMemGb: 12, diskFreeGb: 200, load1: 1, totalMemGb: 32, swapUsedGb: 0, swapTotalGb: 4, claudeSessions: 1, heavySteps: 0 });
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe('notes never send RAM or swap pressure to disk cleanup', () => {
  const squeezed: CapacityFacts = { availMemGb: 1.5, diskFreeGb: 40, load1: 4, totalMemGb: 16, swapUsedGb: 3.1, swapTotalGb: 4, claudeSessions: 12 };
  it('swap and free-memory lines say disk cleanup frees disk, not memory; the disk line does not say it', () => {
    const notes = machineNotes(machineRoom(squeezed, { platform: 'darwin' }));
    expect(notes.filter((n) => /frees disk, not memory/.test(n))).toHaveLength(2);
    const disk = machineNotes(machineRoom({ ...squeezed, availMemGb: 9, swapUsedGb: 0, diskFreeGb: 6, claudeSessions: 3 }, { platform: 'darwin' }));
    expect(disk).toEqual(['6 GB disk free (line 8 GB)']);
    expect(notes.join(' ')).not.toMatch(/delete|clean up|free up (space|disk)/i);
  });

  it('the orchestration guide states it, and recommends no disk cleanup for a memory squeeze', () => {
    const raw = readFileSync(join(ROOT, 'skill/references/super-orchestration.md'), 'utf-8');
    const guide = raw.replace(/\s+/g, ' ');
    expect(guide).toMatch(/Removing worktrees or files frees disk, never memory or swap/);
    expect(guide).toMatch(/`claudeSessions` counts running `claude` processes/);
    // The guide's own size budget (super-orchestration-guide.test.ts): +500 on 2026-10-22 for §2's
    // "ask the way any agent asks", +1,500 on 2026-10-23 for §7's presentation layouts, +150 on
    // 2026-10-23 for a child's pictures (`--for <child>`), +1,200 on 2026-10-23 for the agenda
    // About and reply links, +380 on 2026-10-24 for one section per message and a choice asked in
    // the card, never only in the text (measured +377), +770 on 2026-10-24 for several references in
    // one message, a section per part (measured +768), +100 on 2026-10-24 for heat limiting heavy steps, +400 on 2026-10-25 for a verify script run once per wave, +100 on 2026-10-29 for a whiteboard opening as `whiteboard`, never `board`, +200 on 2026-10-29 for `open … --present` and the landscape filmstrip (measured 19,769), +700 on 2026-10-29 for the AI Team: §1's team check, §4's team in the prompt, a member's job's real event (measured 20,446).
    // Kept with super-orchestration-guide.test.ts's ceiling, which has moved on since (24,700 on 2026-11-03).
    // +450 (plan-r10 Wave 2: every member is a Super) and +500 (the Bypass permission rule), merged in the 0.40.2 cut.
    // +425 (2026-11-03, rapor-kurali: a product mockup in its real look, a sequence as a dc-graph; measured 24,661).
    // +750 (2026-11-06, super-borc-defteri: §1b the owed ledger; measured 25,394).
    // +50 (2026-11-07, test-makbuzu: a check green on the same code prints its receipt; measured 25,475).
    // +1,360 (2026-11-08, planlama-dongusu: the plan stop card is the owner's, a Plan unit carries premise/env/decisions; measured 25,860; same cap as super-orchestration-guide.test.ts).
    // +10 (2026-11-08, 0.41.7 cut: the guide lines of the merged jobs; measured 26,864).
    // +300 (2026-11-09, 0.41.12 cut: the owner's ask card for app requests and the one-task rule; measured 27,169).
    // +420 (2026-11-09, 0.41.13 cut: super-rutin's `super schedule` section; measured 27,585).
    // +250 (2026-11-10, 0.41.14 cut: mcp-giris's mcpSignIn lines; measured 27,823).
    // +750 (2026-11-11, 0.41.15 cut: owner cards, app tools for an app's own agent and shared app data lines; measured 28,479).
    // +200 (2026-11-12, gece-duzeltme B7: lookup-only header, the Super files every task, the per-checkout heavy lock; measured 28,745).
    // +500 (2026-11-12, 0.41.17 cut: the task-filing standard; measured 29,230).
    expect(Buffer.byteLength(raw)).toBeLessThanOrEqual(44_200); // +100 (2026-12-04 yerel-4aralik-f cut: Slack, finding-before-card on event turns and merged guide rows together; measured 44,193). +650 (2026-12-03 yerel-3aralik-e cut: merged guide rows, the finding-before-card text; measured 44,037). +200 (2026-11-30 yerel-30kas cut: merged guide rows; measured 43,414). +150 (2026-11-29 yerel-29kas-a cut: merged guide rows; measured 43,177). +100 (2026-11-27 yerel-27kas-b cut: merged guide rows; measured 43,048). +900 (2026-11-25 cut yerel-25kas: plan-soru-darlama guide rows on a plan card that mixes calls not his, tg-dosya-linki, izin-takilma; measured 42,605). // +500 (2026-11-23 yerel-23kas: kesim-geri-donus returns/Cut-fit/--base/install:cut guide lines, merged onto yerel-22kas-b; to be re-measured). +2,000 (2026-11-22 iyilesme-kalan-6) and +2,100 (uye-karnesi) in the yerel-22kas-b cut; same cap as super-orchestration-guide.test.ts, to be re-measured. +150 (2026-11-22, pencere-kapali-uye: a member answers with the window closed; measured 36,408). +400 (2026-11-22 local cut yerel-21kas-b: the 21 Nov merge of super-sessiz-kalmaz and telegram-sade guide rows; measured 36,258). +500 (2026-11-20 local cut yerel-20kas: hafiza-konu-skill names the project skill in a brief, ajanda-mesaj-bagi adds `super note link`; measured 35,845). 35,150 → 35,400 (measured 35,353; 2026-11-19 merge: uye-supere-yazar's super team tell joins soru-azaltma). 32,600 → 35,150 (2026-11-18, soru-azaltma: the ask rules by kind open §2; same cap as super-orchestration-guide.test.ts; measured 35,109). Before: 32,500 → 32,600 with telegram-cevaplayan's shown=owner line (2026-11-16 local cut; same cap as super-orchestration-guide.test.ts; measured 32,590). 30,600 → 32,500 with the 2026-11-15 local cut (same cap as super-orchestration-guide.test.ts; measured 32,436). 30,200 → 30,600 with the `window` answer of a screen verb (2026-11-14, 0.41.21 cut; same cap as super-orchestration-guide.test.ts). 29,600 → 30,200 with super-push-red's --outward rule and brief-file line (2026-11-12; same cap as super-orchestration-guide.test.ts). 29,300 → 29,600 with plan-soru-ozet's plan-child rule (2026-11-12, 0.41.18 cut; same cap as super-orchestration-guide.test.ts)
  });
});
