/**
 * Which accounts have room for a child (plan model-bilgisi D5, C3): per account, never per tool;
 * an unreadable reading is room; 100 = always room; never throws.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sandboxDirFor, setAgentThreshold, upsertClaudeAccount, writeClaudeAccounts } from '../../src/lib/claude-accounts.js';
import { claudeAccountsWithRoom } from '../../src/lib/automations/account.js';
import { accountsWithRoom, claudeNearLimit, thresholdOf } from '../../src/lib/super/tool-headroom.js';

const T = Date.UTC(2026, 11, 20, 12, 0, 0);
let home: string;
let realHome: string | undefined;

beforeEach(() => {
  realHome = process.env.HOME;
  home = realpathSync(mkdtempSync(join(tmpdir(), 'dc-headroom-')));
  process.env.HOME = home;
  mkdirSync(join(home, '.dreamcontext'), { recursive: true });
});
afterEach(() => {
  if (realHome === undefined) delete process.env.HOME; else process.env.HOME = realHome;
  rmSync(home, { recursive: true, force: true });
});

function account(id: string, preferred = false, ownerOnly = false): void {
  upsertClaudeAccount({
    id, accountUuid: `uuid-${id}`, email: `${id}@example.test`, organizationUuid: 'org',
    organizationName: 'Example Org', tier: 'max', configDir: sandboxDirFor(id, home), preferred, ...(ownerOnly ? { ownerOnly: true } : {}),
  } as never, home);
  mkdirSync(sandboxDirFor(id, home), { recursive: true });
}
function reading(id: string, session: number, weekly: number): void {
  writeFileSync(join(sandboxDirFor(id, home), '.claude.json'), JSON.stringify({
    oauthAccount: { emailAddress: `${id}@example.test` },
    cachedUsageUtilization: {
      fetchedAtMs: T,
      utilization: {
        five_hour: { utilization: session, resets_at: new Date(T + 3_600_000).toISOString() },
        seven_day: { utilization: weekly, resets_at: new Date(T + 3 * 86_400_000).toISOString() },
      },
    },
  }));
}

describe('claude accounts with room', () => {
  it('a full account drops out, one under the threshold stays; all full = near its limit', () => {
    account('one', true);
    account('two');
    reading('one', 95, 40);
    reading('two', 10, 20);
    setAgentThreshold(80, home);
    expect(claudeAccountsWithRoom({ home, now: T })).toEqual(['two']);
    expect(claudeNearLimit(home, T)).toBe(false);
    reading('two', 10, 85);
    expect(claudeAccountsWithRoom({ home, now: T })).toEqual([]);
    expect(claudeNearLimit(home, T)).toBe(true);
  });

  it('threshold 100 = always room, never near its limit', () => {
    account('one', true);
    reading('one', 99, 99);
    setAgentThreshold(100, home);
    expect(thresholdOf('claude', home)).toBe(100);
    expect(claudeNearLimit(home, T)).toBe(false);
  });

  it('an unreadable reading is room (fail open); no register = the machine\'s own account', () => {
    account('one', true);
    writeFileSync(join(sandboxDirFor('one', home), '.claude.json'), JSON.stringify({ oauthAccount: { emailAddress: 'one@example.test' } }));
    expect(claudeAccountsWithRoom({ home, now: T })).toEqual(['one']);
    writeClaudeAccounts([], home);
    expect(accountsWithRoom('claude', home, T).map((a) => a.id)).toEqual(['default']);
  });
});

describe('other tools', () => {
  it('a tool with no signed-in account has no room and never throws', () => {
    expect(accountsWithRoom('codex', join(home, 'nowhere'), T)).toEqual([]);
    expect(accountsWithRoom('antigravity', join(home, 'nowhere'), T)).toEqual([]);
  });
});
