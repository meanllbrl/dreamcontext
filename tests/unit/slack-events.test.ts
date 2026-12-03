/**
 * Which Slack events the agents act on (slack-izin-profili S2, criterion 10): only this app's
 * events of this workspace, never a bot's (or its own) message, an edit or another subtype (a
 * thread broadcast is the one subtype taken), an unticked channel or a switched-off agent gets
 * nothing, and a DM is only ever a pairing check. Fictional workspace and people.
 */
import { describe, expect, it } from 'vitest';
import { admitChannelMessage, admitSlack, mentionsApp, pairingCodeOf, plainOfSlack, type SlackEventPayload } from '../../src/lib/slack/events.js';
import type { SlackApp } from '../../src/lib/slack/contract.js';

const APP: SlackApp = {
  v: 1, botToken: `xoxb-${'1'.repeat(24)}`, appToken: `xapp-${'2'.repeat(24)}`, teamId: 'T0ACME', teamName: 'Acme',
  appId: 'A0APP', botUserId: 'U0BOT', botId: 'B0BOT', ownerUserId: 'U0DENIZ', ownerLabel: 'Deniz',
  agents: { super: { on: true, channels: [{ id: 'C0URUN', name: 'urun' }] }, funnel: { on: false, channels: [{ id: 'C0FUNNEL', name: 'funnel' }] } },
};

const mention = (over: Record<string, unknown> = {}, env: Record<string, unknown> = {}): SlackEventPayload => ({
  type: 'event_callback', team_id: 'T0ACME', api_app_id: 'A0APP', event_id: 'Ev1',
  event: { type: 'app_mention', channel: 'C0URUN', user: 'U0CAN', text: '<@U0BOT> DAU ne?', ts: '1733222333.000100', ...over },
  ...env,
} as SlackEventPayload);

describe('admitSlack: a mention in a ticked channel', () => {
  it('becomes a room message for the channel\'s agent, the thread being the message itself', () => {
    const a = admitSlack(APP, mention());
    expect(a).toMatchObject({ kind: 'room', target: 'super', channel: 'C0URUN', user: 'U0CAN', team: 'T0ACME', personId: 'slack:T0ACME:U0CAN', owner: false, otherTeam: false, text: 'DAU ne?', ts: '1733222333.000100', thread: '1733222333.000100' });
  });

  it('in a thread answers in that thread; the owner is flagged', () => {
    expect(admitSlack(APP, mention({ thread_ts: '1733222000.000001' }))).toMatchObject({ kind: 'room', thread: '1733222000.000001' });
    expect(admitSlack(APP, mention({ user: 'U0DENIZ' }))).toMatchObject({ kind: 'room', owner: true, personId: 'slack:T0ACME:U0DENIZ' });
  });

  it('a person of another workspace (Slack Connect) keeps their own team in the id and is never the owner', () => {
    const a = admitSlack(APP, mention({ user: 'U0DENIZ', user_team: 'T0OTHER' }));
    expect(a).toMatchObject({ kind: 'room', team: 'T0OTHER', personId: 'slack:T0OTHER:U0DENIZ', owner: false, otherTeam: true });
  });

  it('a thread broadcast is the one subtype taken', () => {
    expect(admitSlack(APP, mention({ subtype: 'thread_broadcast', thread_ts: '1733222000.000001' }))).toMatchObject({ kind: 'room', thread: '1733222000.000001' });
  });
});

describe('admitSlack: ignored (criterion 10)', () => {
  const cases: [string, SlackEventPayload, string][] = [
    ['a bot', mention({ bot_id: 'B0OTHER' }), 'bot'],
    ['this app', mention({ app_id: 'A0APP' }), 'bot'],
    ['its own user', mention({ user: 'U0BOT' }), 'own'],
    ['an edit', mention({ subtype: 'message_changed' }), 'subtype'],
    ['a deletion', mention({ subtype: 'message_deleted' }), 'subtype'],
    ['a hidden one', mention({ hidden: true }), 'hidden'],
    ['another app', mention({}, { api_app_id: 'A0OTHER' }), 'other_app'],
    ['another workspace', mention({}, { team_id: 'T0OTHER' }), 'other_team'],
    ['an unticked channel', mention({ channel: 'C0RANDOM' }), 'unticked'],
    ['a switched-off agent', mention({ channel: 'C0FUNNEL' }), 'agent_off'],
    ['a DM channel as a mention', mention({ channel: 'D0DM' }), 'not_a_channel'],
    ['an empty mention', mention({ text: '<@U0BOT>' }), 'empty'],
    ['no user', mention({ user: undefined }), 'no_user'],
    ['not an event', { type: 'url_verification' } as SlackEventPayload, 'not_an_event'],
  ];
  for (const [name, p, why] of cases) {
    it(name, () => { expect(admitSlack(APP, p)).toEqual({ kind: 'ignore', why }); });
  }

  it('before the owner is paired nobody is answered', () => {
    expect(admitSlack({ ...APP, ownerUserId: null }, mention({ user: 'U0DENIZ' }))).toEqual({ kind: 'ignore', why: 'not_paired' });
  });

  it('a plain channel message (not a mention) is not acted on', () => {
    expect(admitSlack(APP, mention({ type: 'message', channel_type: 'channel' }))).toEqual({ kind: 'ignore', why: 'other_event' });
  });
});

describe('DMs carry only pairing', () => {
  const dm = (over: Record<string, unknown> = {}): SlackEventPayload => mention({ type: 'message', channel_type: 'im', channel: 'D0DM', text: 'bagla ABC', ...over });
  it('a person\'s DM is a dm, never a room', () => {
    expect(admitSlack(APP, dm())).toEqual({ kind: 'dm', channel: 'D0DM', user: 'U0CAN', team: 'T0ACME', text: 'bagla ABC' });
  });
  it('a bot\'s DM, an edit or the app\'s own DM is ignored', () => {
    expect(admitSlack(APP, dm({ bot_id: 'B0X' })).kind).toBe('ignore');
    expect(admitSlack(APP, dm({ subtype: 'message_changed' })).kind).toBe('ignore');
    expect(admitSlack(APP, dm({ user: 'U0BOT' })).kind).toBe('ignore');
  });
  it('pairingCodeOf reads only `bagla <code>`', () => {
    const code = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
    expect(pairingCodeOf(`bagla ${code}`)).toBe(code);
    expect(pairingCodeOf(`  Bağla   ${code.toLowerCase()} `)).toBe(code);
    expect(pairingCodeOf(`bagla ${code} lütfen`)).toBeNull();
    expect(pairingCodeOf('merhaba')).toBeNull();
  });
});

describe('plain text and mentions', () => {
  it('drops the app\'s mention, keeps other mentions readable and decodes Slack\'s escapes', () => {
    expect(plainOfSlack('<@U0BOT> <@U0CAN|can> <#C0URUN|urun> <!channel> a &lt;b&gt; &amp; <https://x.example|site>', 'U0BOT'))
      .toBe('@can #urun @channel a <b> & site (https://x.example)');
  });
  it('mentionsApp finds the app\'s mention only', () => {
    expect(mentionsApp('hey <@U0BOT>', 'U0BOT')).toBe(true);
    expect(mentionsApp('hey <@U0CAN>', 'U0BOT')).toBe(false);
    expect(mentionsApp(undefined, 'U0BOT')).toBe(false);
  });
  it('admitChannelMessage (catch-up) applies the same checks', () => {
    expect(admitChannelMessage(APP, 'C0URUN', { user: 'U0CAN', text: '<@U0BOT> selam', ts: '1733222333.000100' })).toMatchObject({ kind: 'room', text: 'selam' });
    expect(admitChannelMessage(APP, 'C0URUN', { bot_id: 'B0X', user: 'U0CAN', text: '<@U0BOT> selam', ts: '1733222333.000100' })).toEqual({ kind: 'ignore', why: 'bot' });
  });
});
