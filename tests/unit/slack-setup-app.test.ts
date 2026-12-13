/**
 * "Add to Slack" pressed again after a half-made app (owner 2026-12-13, A0CRZ6QMXAP): the app
 * Slack already made is reused, never a second one; its name and picture follow the agent's (the
 * project's own name for the main agent, never "Super"); Slack's refusal to verify the address is
 * named as such. A fake Slack reaching the REAL ingress over HTTP; never the real Slack.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { agentApp, setUpAgentApp } from '../../src/lib/slack/apps.js';
import { forgetHeldSlackHashes } from '../../src/lib/slack/store.js';
import { slackAgentName } from '../../src/lib/slack/manifest.js';
import { SlackWeb, slackErrorText } from '../../src/lib/slack/web.js';
import { SlackIngress } from '../../src/server/slack/ingress.js';
import { CFG_ACCESS, FakeSlack } from '../helpers/fake-slack.js';

const SCOPE = '0123456789abcdef';
const HOST = 'mac-abcdefgh.dreamcontext.app';
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);

let home: string;
let slack: FakeSlack;
let web: SlackWeb;
let ingress: SlackIngress;

const press = (o: { name?: string; icon?: Uint8Array | null } = {}) => setUpAgentApp({
  web, cfgToken: CFG_ACCESS(1), scope: SCOPE, target: 'super', host: HOST, home,
  name: o.name ?? slackAgentName({ target: 'super', projectName: 'dreamcontext' }),
  clashName: slackAgentName({ target: 'super', projectName: 'dreamcontext', clash: true }),
  verifyWaitMs: 1000, sleep: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 20))),
  icon: async () => (o.icon === undefined ? PNG : o.icon),
});
const creates = () => slack.calls.filter((c) => c.method === 'apps.manifest.create').length;
const nameOf = (appId: string) => (slack.apps.get(appId)!.manifest.display_information as { name: string }).name;

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'slk-setup-'));
  forgetHeldSlackHashes();
  slack = new FakeSlack();
  web = new SlackWeb({ fetch: slack.fetch });
  ingress = new SlackIngress({ hub: () => null, home });
  slack.ingress = `http://127.0.0.1:${await ingress.start()}`;
});
afterEach(async () => { await ingress.stop(); rmSync(home, { recursive: true, force: true }); });

describe('Add to Slack after a half-made app', () => {
  it('Slack could not verify the address: named url_not_verified, the made app kept; the next press reuses it', async () => {
    slack.hostDown = true;
    const first = await press();
    expect(first).toEqual({ ok: false, error: 'url_not_verified', stage: 'update' });
    expect(creates()).toBe(1);
    const appId = agentApp(SCOPE, 'super', home)!.appId;
    expect(agentApp(SCOPE, 'super', home)!.state).toBe('created');
    slack.hostDown = false;
    const again = await press();
    expect(again).toMatchObject({ ok: true, appId });
    expect(creates()).toBe(1);
    expect(slack.apps.size).toBe(1);
    expect(agentApp(SCOPE, 'super', home)!.state).toBe('url-set');
  });

  it('an app made under the old "<folder> Super" name takes the project\'s name and picture on the next press', async () => {
    slack.hostDown = true;
    await press({ name: 'dreamcontext-brain Super' });
    const appId = agentApp(SCOPE, 'super', home)!.appId;
    expect(nameOf(appId)).toBe('dreamcontext-brain Super');
    slack.hostDown = false;
    expect(await press()).toMatchObject({ ok: true, appId });
    expect(nameOf(appId)).toBe('dreamcontext');
    expect((slack.apps.get(appId)!.manifest.features as { bot_user: { display_name: string } }).bot_user.display_name).toBe('dreamcontext');
    expect(agentApp(SCOPE, 'super', home)!.name).toBe('dreamcontext');
    expect(slack.icons.get(appId)).toBe(PNG.length);
    expect(slack.apps.size).toBe(1);
  });

  it('an installed-ready app renamed later is renamed in Slack; no picture = Slack\'s default, never a failed press', async () => {
    expect(await press({ name: 'Old name', icon: null })).toMatchObject({ ok: true });
    const appId = agentApp(SCOPE, 'super', home)!.appId;
    expect(slack.icons.has(appId)).toBe(false);
    expect(await press({ icon: null })).toMatchObject({ ok: true, appId });
    expect(nameOf(appId)).toBe('dreamcontext');
  });

  it('a refused icon never fails the press; it is reported beside it', async () => {
    const fetchIcon = slack.fetch;
    slack.fetch = async (url, init) => (url.endsWith('apps.icon.set')
      ? { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ ok: false, error: 'invalid_icon_size' }) }
      : fetchIcon(url, init));
    web = new SlackWeb({ fetch: slack.fetch });
    expect(await press()).toMatchObject({ ok: true, iconError: 'invalid_icon_size' });
  });

  it('slackErrorText names the field Slack pointed at', () => {
    expect(slackErrorText({ ok: false, error: 'invalid_manifest', errors: [{ pointer: '/settings/event_subscriptions/request_url' }] })).toBe('invalid_manifest:request_url');
    expect(slackErrorText({ ok: false, error: 'invalid_auth' })).toBe('invalid_auth');
  });
});
