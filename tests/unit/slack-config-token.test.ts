/**
 * The owner's App Configuration Token (slack-uye-botlari D1, C1 S1): checked with Slack by one
 * renewal when pasted, renewed once at a time when it ends, never another workspace's; the first
 * install sets the workspace and the owner, every later one must match; disconnect keeps the host
 * key (the Slack host stays the same). Fake Slack only.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CFG_ACCESS, CFG_REFRESH, FakeSlack } from '../helpers/fake-slack.js';
import { SlackWeb } from '../../src/lib/slack/web.js';
import { claimOwner, configAccess, forgetSlackConfig, saveConfigToken, slackHostKey } from '../../src/lib/slack/config-token.js';
import { forgetHeldSlackHashes, readSlackConfig, slackConfigFile } from '../../src/lib/slack/store.js';
import { SLACK_CONFIG_RENEW_MS, SLACK_HOST_KEY_RE } from '../../src/lib/slack/contract.js';

let home: string; let slack: FakeSlack; let web: SlackWeb;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'slk-cfg-'));
  forgetHeldSlackHashes();
  slack = new FakeSlack();
  web = new SlackWeb({ fetch: slack.fetch, home });
});
afterEach(() => { rmSync(home, { recursive: true, force: true }); });

const rotations = () => slack.calls.filter((c) => c.method === 'tooling.tokens.rotate').length;

describe('saveConfigToken', () => {
  it('the pasted pair is renewed once with Slack and the NEW pair kept, 0600', async () => {
    expect(await saveConfigToken(web, CFG_ACCESS(1), CFG_REFRESH(1), home)).toEqual({ ok: true });
    expect(rotations()).toBe(1);
    const c = readSlackConfig(home).config!;
    expect(c.cfg).toMatchObject({ access: CFG_ACCESS(2), refresh: CFG_REFRESH(2) });
    expect(c.cfg!.exp).toBeGreaterThan(Date.now());
    expect(statSync(slackConfigFile(home)).mode & 0o777).toBe(0o600);
  });
  it('malformed tokens never reach Slack; a refused refresh keeps nothing', async () => {
    expect(await saveConfigToken(web, 'xoxb-123', CFG_REFRESH(1), home)).toEqual({ ok: false, error: 'bad_config_token' });
    expect(await saveConfigToken(web, CFG_ACCESS(1), 'nope', home)).toEqual({ ok: false, error: 'bad_refresh_token' });
    expect(rotations()).toBe(0);
    expect(await saveConfigToken(web, CFG_ACCESS(1), CFG_REFRESH(7), home)).toEqual({ ok: false, error: 'invalid_refresh_token' });
    expect(readSlackConfig(home).config).toBeNull();
  });
  it('a token of another workspace than the connected one is refused', async () => {
    await saveConfigToken(web, CFG_ACCESS(1), CFG_REFRESH(1), home);
    expect(claimOwner({ id: 'T0ACME', name: 'Acme' }, 'U0DENIZ', 'Deniz', home)).toEqual({ ok: true, first: true });
    slack.team = { id: 'T0OTHER', name: 'Other' };
    expect(await saveConfigToken(web, CFG_ACCESS(2), CFG_REFRESH(2), home)).toEqual({ ok: false, error: 'other_workspace' });
  });
});

describe('configAccess', () => {
  it('a live token is used as is; an ending one is renewed ONCE for concurrent callers', async () => {
    await saveConfigToken(web, CFG_ACCESS(1), CFG_REFRESH(1), home);
    expect(await configAccess(web, home)).toBe(CFG_ACCESS(2));
    expect(rotations()).toBe(1);
    const exp = readSlackConfig(home).config!.cfg!.exp;
    const later = () => exp - SLACK_CONFIG_RENEW_MS + 1;
    const [a, b, c] = await Promise.all([configAccess(web, home, later), configAccess(web, home, later), configAccess(web, home, later)]);
    expect(rotations()).toBe(2);
    expect(new Set([a, b, c])).toEqual(new Set([CFG_ACCESS(3)]));
    expect(readSlackConfig(home).config!.cfg!.access).toBe(CFG_ACCESS(3));
  });
  it('no token, or a refused renewal: null ("Reconnect Slack")', async () => {
    expect(await configAccess(web, home)).toBeNull();
    await saveConfigToken(web, CFG_ACCESS(1), CFG_REFRESH(1), home);
    slack.refuse.set('tooling.tokens.rotate', 'invalid_refresh_token');
    expect(await configAccess(web, home, () => Date.now() + 13 * 3600_000)).toBeNull();
  });
});

describe('claimOwner and the host key', () => {
  it('the first install sets workspace and owner; another user or workspace is refused after', async () => {
    await saveConfigToken(web, CFG_ACCESS(1), CFG_REFRESH(1), home);
    expect(claimOwner({ id: 'T0ACME', name: 'Acme' }, 'U0DENIZ', 'Deniz', home)).toEqual({ ok: true, first: true });
    expect(claimOwner({ id: 'T0ACME', name: 'Acme' }, 'U0DENIZ', 'Deniz', home)).toEqual({ ok: true, first: false });
    expect(claimOwner({ id: 'T0ACME', name: 'Acme' }, 'U0CAN', 'Can', home)).toEqual({ ok: false, error: 'other_user' });
    expect(claimOwner({ id: 'T0OTHER', name: 'Other' }, 'U0DENIZ', 'Deniz', home)).toEqual({ ok: false, error: 'other_workspace' });
    expect(readSlackConfig(home).config).toMatchObject({ team: { id: 'T0ACME' }, ownerUserId: 'U0DENIZ', ownerLabel: 'Deniz' });
  });
  it('no config: refused', () => {
    expect(claimOwner({ id: 'T0ACME', name: 'Acme' }, 'U0DENIZ', null, home)).toEqual({ ok: false, error: 'no_config' });
  });
  it('the host key is minted once and survives a disconnect', async () => {
    const key = slackHostKey(home);
    expect(key).toMatch(SLACK_HOST_KEY_RE);
    expect(slackHostKey(home)).toBe(key);
    await saveConfigToken(web, CFG_ACCESS(1), CFG_REFRESH(1), home);
    claimOwner({ id: 'T0ACME', name: 'Acme' }, 'U0DENIZ', 'Deniz', home);
    forgetSlackConfig(home);
    const c = readSlackConfig(home).config!;
    expect(c).toMatchObject({ cfg: null, team: null, ownerUserId: null, hostKey: key });
  });
});
