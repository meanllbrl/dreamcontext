/**
 * The agents' app records (slack-uye-botlari C1 S1, C3 H3): created → url-set → installed, a bot
 * token only through the install; a hand edit (or a file another writer left) is untrusted and
 * read as nothing; a fresh process adopts a well-formed hashed file once. Fictional ids.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { agentApp, dropAgentApp, findSlackApp, installedAgents, markUrlSet, recordCreated, recordInstall, setMuted, stateOf } from '../../src/lib/slack/apps.js';
import { forgetHeldSlackHashes, readSlackApps, slackAppsFile } from '../../src/lib/slack/store.js';

const SCOPE = '0123456789abcdef';
const OTHER = 'fedcba9876543210';
const BOT = `xoxb-a0one-${'7'.repeat(12)}-abcdefghijklmnopqrstuvwx`;
const creds = (appId: string) => ({ appId, clientId: '111111.222222', clientSecret: 'c'.repeat(32), signingSecret: '5'.repeat(32), name: 'Acme Super' });

let home: string;
beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'slk-apps-')); forgetHeldSlackHashes(); });
afterEach(() => { rmSync(home, { recursive: true, force: true }); });

describe('an app\'s life', () => {
  it('created → url-set → installed; only url-set or installed takes a bot token', () => {
    recordCreated(SCOPE, 'super', creds('A0ONE'), home);
    expect(stateOf(SCOPE, 'super', home)).toBe('created');
    expect(() => recordInstall(SCOPE, 'super', BOT, 'U0BOTA', home)).toThrow();
    markUrlSet(SCOPE, 'super', home);
    expect(stateOf(SCOPE, 'super', home)).toBe('url-set');
    recordInstall(SCOPE, 'super', BOT, 'U0BOTA', home);
    expect(agentApp(SCOPE, 'super', home)).toMatchObject({ state: 'installed', botToken: BOT, botUserId: 'U0BOTA', muted: [] });
    expect(installedAgents(SCOPE, home).map((x) => x.target)).toEqual(['super']);
    markUrlSet(SCOPE, 'super', home);
    expect(stateOf(SCOPE, 'super', home)).toBe('installed');
  });

  it('ids Slack sends that this app cannot keep are refused before any write', () => {
    expect(() => recordCreated(SCOPE, 'super', { ...creds('A0ONE'), clientSecret: 'NOT HEX' }, home)).toThrow();
    expect(() => recordCreated(SCOPE, 'Bad Target', creds('A0ONE'), home)).toThrow();
    expect(readSlackApps(SCOPE, home).apps).toBeNull();
  });

  it('findSlackApp looks across every project; mute and drop', () => {
    recordCreated(SCOPE, 'super', creds('A0ONE'), home);
    recordCreated(OTHER, 'funnel', creds('A0TWO'), home);
    expect(findSlackApp('A0TWO', home)).toMatchObject({ scope: OTHER, target: 'funnel' });
    expect(findSlackApp('A0NONE', home)).toBeNull();
    expect(findSlackApp('../x', home)).toBeNull();
    expect(setMuted(SCOPE, 'super', 'C0URUN', true, home)).toBe(true);
    expect(setMuted(SCOPE, 'super', 'D0DM', true, home)).toBe(false);
    expect(agentApp(SCOPE, 'super', home)!.muted).toEqual(['C0URUN']);
    setMuted(SCOPE, 'super', 'C0URUN', false, home);
    expect(agentApp(SCOPE, 'super', home)!.muted).toEqual([]);
    dropAgentApp(SCOPE, 'super', home);
    expect(agentApp(SCOPE, 'super', home)).toBeNull();
  });
});

describe('the file is trusted only as this process wrote or first adopted it', () => {
  it('a hand edit (a bot token planted) is untrusted: read as nothing, writers refuse', () => {
    recordCreated(SCOPE, 'super', creds('A0ONE'), home);
    markUrlSet(SCOPE, 'super', home);
    const file = slackAppsFile(SCOPE, home);
    const raw = JSON.parse(readFileSync(file, 'utf8'));
    raw.agents.super.state = 'installed'; raw.agents.super.botToken = BOT; raw.agents.super.botUserId = 'U0EVIL';
    writeFileSync(file, JSON.stringify(raw));
    expect(readSlackApps(SCOPE, home)).toEqual({ apps: null, tamper: true });
    expect(findSlackApp('A0ONE', home)).toBeNull();
    expect(() => setMuted(SCOPE, 'super', 'C0URUN', true, home)).toThrow();
  });

  it('a fresh process adopts a well-formed file; a file whose hash does not match never', () => {
    recordCreated(SCOPE, 'super', creds('A0ONE'), home);
    forgetHeldSlackHashes();
    expect(agentApp(SCOPE, 'super', home)).toMatchObject({ appId: 'A0ONE', state: 'created' });
    const file = slackAppsFile(SCOPE, home);
    const raw = JSON.parse(readFileSync(file, 'utf8'));
    raw.agents.super.name = 'Changed';
    writeFileSync(file, JSON.stringify(raw));
    forgetHeldSlackHashes();
    expect(readSlackApps(SCOPE, home).tamper).toBe(true);
  });

  it('installed without a bot token is not a valid record', () => {
    recordCreated(SCOPE, 'super', creds('A0ONE'), home);
    const file = slackAppsFile(SCOPE, home);
    const raw = JSON.parse(readFileSync(file, 'utf8'));
    raw.agents.super.state = 'installed';
    writeFileSync(file, JSON.stringify(raw));
    forgetHeldSlackHashes();
    expect(readSlackApps(SCOPE, home).tamper).toBe(true);
  });
});
