/**
 * Which Slack events an agent acts on (slack-uye-botlari C3 I2, D5): only its own app's events of
 * the Mac's workspace; never a bot's (or one of this Mac's agents') message, an edit or another
 * subtype (a thread broadcast is the one subtype taken), a muted channel or a DM. A mention of THIS
 * agent's bot is its room; a thread message with no mention starts nothing (owner 2026-12-14).
 * Fictional workspace and people.
 */
import { describe, expect, it } from 'vitest';
import { admitChannelMessage, admitSlack, mentionsApp, plainOfSlack, type AgentContext, type SlackEventPayload } from '../../src/lib/slack/events.js';

const THREAD = '1733222000.000001';

const ctx = (over: Partial<AgentContext> = {}): AgentContext => ({
  appId: 'A0APP', target: 'super', botUserId: 'U0BOT', muted: ['C0MUTED'], teamId: 'T0ACME', ownerUserId: 'U0DENIZ',
  ourBots: new Set(['U0BOT', 'U0FUNNEL']),
  lastAnswerer: (_c, t) => (t === THREAD ? 'super' : t === '1733222000.000002' ? 'funnel' : null),
  ...over,
});

const mention = (over: Record<string, unknown> = {}, env: Record<string, unknown> = {}): SlackEventPayload => ({
  type: 'event_callback', team_id: 'T0ACME', api_app_id: 'A0APP', event_id: 'Ev1',
  event: { type: 'app_mention', channel: 'C0URUN', user: 'U0CAN', text: '<@U0BOT> DAU ne?', ts: '1733222333.000100', ...over },
  ...env,
} as SlackEventPayload);

const plain = (over: Record<string, unknown> = {}): SlackEventPayload => mention({ type: 'message', channel_type: 'channel', text: 'peki ya dün?', ...over });

describe('admitSlack: a mention of this agent', () => {
  it('becomes a room message for this agent, the thread being the message itself', () => {
    expect(admitSlack(ctx(), mention())).toMatchObject({ kind: 'room', target: 'super', channel: 'C0URUN', user: 'U0CAN', team: 'T0ACME', personId: 'slack:T0ACME:U0CAN', owner: false, otherTeam: false, text: 'DAU ne?', ts: '1733222333.000100', thread: '1733222333.000100', via: 'mention' });
  });

  it('in a thread answers in that thread; the owner is flagged', () => {
    expect(admitSlack(ctx(), mention({ thread_ts: '1733222000.000009' }))).toMatchObject({ kind: 'room', thread: '1733222000.000009', via: 'mention' });
    expect(admitSlack(ctx(), mention({ user: 'U0DENIZ' }))).toMatchObject({ kind: 'room', owner: true, personId: 'slack:T0ACME:U0DENIZ' });
  });

  it('a person of another workspace (Slack Connect) keeps their own team in the id and is never the owner', () => {
    expect(admitSlack(ctx(), mention({ user: 'U0DENIZ', user_team: 'T0OTHER' }))).toMatchObject({ kind: 'room', team: 'T0OTHER', personId: 'slack:T0OTHER:U0DENIZ', owner: false, otherTeam: true });
  });

  it('a thread broadcast is the one subtype taken', () => {
    expect(admitSlack(ctx(), mention({ subtype: 'thread_broadcast', thread_ts: THREAD }))).toMatchObject({ kind: 'room', thread: THREAD });
  });

  it('two agents mentioned in one message: each agent\'s app admits it for itself', () => {
    const both = { text: '<@U0BOT> <@U0FUNNEL> ikiniz de bakın' };
    expect(admitSlack(ctx(), mention(both))).toMatchObject({ kind: 'room', target: 'super', text: '@U0FUNNEL ikiniz de bakın' });
    const funnel = ctx({ appId: 'A0FUN', target: 'funnel', botUserId: 'U0FUNNEL' });
    expect(admitSlack(funnel, mention(both, { api_app_id: 'A0FUN' }))).toMatchObject({ kind: 'room', target: 'funnel', text: '@U0BOT ikiniz de bakın' });
  });
});

describe('only a mention starts a turn (owner 2026-12-14)', () => {
  it('no mention, in the thread this agent answered last: nothing (its words are context on the next tag)', () => {
    expect(admitSlack(ctx(), plain({ thread_ts: THREAD }))).toEqual({ kind: 'ignore', why: 'untagged_thread' });
  });
  it('a follow-up that mentions another of this Mac\'s agents is not this one\'s', () => {
    expect(admitSlack(ctx(), plain({ thread_ts: THREAD, text: '<@U0FUNNEL> sen bak' }))).toEqual({ kind: 'ignore', why: 'untagged_thread' });
  });
  it('a plain channel message outside a thread is not acted on', () => {
    expect(admitSlack(ctx(), plain())).toEqual({ kind: 'ignore', why: 'not_for_this_agent' });
  });
  it('a mention in a thread says it is in one', () => {
    expect(admitSlack(ctx(), mention({ thread_ts: THREAD }))).toMatchObject({ kind: 'room', inThread: true, thread: THREAD });
    expect(admitSlack(ctx(), mention())).toMatchObject({ kind: 'room', inThread: false });
  });
});

describe('files, shared messages and edits (slack-oda-gorunum)', () => {
  const f = (id: string, url = `https://files.slack.com/files-pri/T0ACME-${id}/x.png`) => ({ id, name: 'x.png', mimetype: 'image/png', size: 10, url_private_download: url });
  it('a file_share mention lists its files and a shared message\'s files once each; only Slack\'s file host', () => {
    const a = admitSlack(ctx(), mention({ subtype: 'file_share', files: [f('F0A'), f('F0EVIL', 'https://evil.example/x.png')], attachments: [{ is_share: true, author_name: 'Fatih', text: 'bak', files: [f('F0B'), f('F0A')] }] }));
    expect(a).toMatchObject({ kind: 'room', shared: 'Fatih: bak' });
    expect((a as { files: { id: string }[] }).files.map((x) => x.id)).toEqual(['F0A', 'F0B']);
  });
  it('a mention with only a file (no words) is still a turn', () => {
    expect(admitSlack(ctx(), mention({ text: '<@U0BOT>', files: [f('F0A')] }))).toMatchObject({ kind: 'room', text: '' });
  });
  it('an edit that adds the mention is a mention; one that already had it is not', () => {
    const edit = (prev: string, now: string) => mention({ type: 'message', subtype: 'message_changed', hidden: true, message: { type: 'message', user: 'U0DENIZ', text: now, ts: '1733222333.000100' }, previous_message: { text: prev } });
    expect(admitSlack(ctx(), edit('buna bak', 'buna bak <@U0BOT>'))).toMatchObject({ kind: 'room', text: 'buna bak', owner: true });
    expect(admitSlack(ctx(), edit('<@U0BOT> buna bak', '<@U0BOT> buna bak!'))).toEqual({ kind: 'ignore', why: 'already_tagged' });
  });
});

describe('admitSlack: ignored (criterion 10)', () => {
  const cases: [string, SlackEventPayload, string][] = [
    ['a bot', mention({ bot_id: 'B0OTHER' }), 'bot'],
    ['this app', mention({ app_id: 'A0APP' }), 'bot'],
    ['its own user', mention({ user: 'U0BOT' }), 'own'],
    ['another of this Mac\'s agents', mention({ user: 'U0FUNNEL' }), 'own'],
    ['an edit', mention({ subtype: 'message_changed' }), 'subtype'],
    ['a deletion', mention({ subtype: 'message_deleted' }), 'subtype'],
    ['a hidden one', mention({ hidden: true }), 'hidden'],
    ['another app', mention({}, { api_app_id: 'A0OTHER' }), 'other_app'],
    ['another workspace', mention({}, { team_id: 'T0OTHER' }), 'other_team'],
    ['a muted channel', mention({ channel: 'C0MUTED' }), 'muted'],
    ['a DM channel', mention({ channel: 'D0DM' }), 'not_a_channel'],
    ['a DM by channel type', plain({ channel_type: 'im', thread_ts: THREAD }), 'not_a_channel'],
    ['an empty mention', mention({ text: '<@U0BOT>' }), 'empty'],
    ['no user', mention({ user: undefined }), 'no_user'],
    ['another event', mention({ type: 'reaction_added' }), 'other_event'],
    ['not an event', { type: 'url_verification' } as SlackEventPayload, 'not_an_event'],
  ];
  for (const [name, p, why] of cases) {
    it(name, () => { expect(admitSlack(ctx(), p)).toEqual({ kind: 'ignore', why }); });
  }

  it('before the first install (workspace and owner unknown) nobody is answered', () => {
    expect(admitSlack(ctx({ ownerUserId: null }), mention({ user: 'U0DENIZ' }))).toEqual({ kind: 'ignore', why: 'not_installed' });
    expect(admitSlack(ctx({ teamId: null }), mention())).toEqual({ kind: 'ignore', why: 'other_team' });
  });
});

describe('plain text and mentions', () => {
  it('drops the agent\'s mention, keeps other mentions readable and decodes Slack\'s escapes', () => {
    expect(plainOfSlack('<@U0BOT> <@U0CAN|can> <#C0URUN|urun> <!channel> a &lt;b&gt; &amp; <https://x.example|site>', 'U0BOT'))
      .toBe('@can #urun @channel a <b> & site (https://x.example)');
  });
  it('mentionsApp finds this bot\'s mention only', () => {
    expect(mentionsApp('hey <@U0BOT>', 'U0BOT')).toBe(true);
    expect(mentionsApp('hey <@U0CAN>', 'U0BOT')).toBe(false);
    expect(mentionsApp(undefined, 'U0BOT')).toBe(false);
  });
  it('admitChannelMessage (catch-up) applies the same checks', () => {
    expect(admitChannelMessage(ctx(), 'C0URUN', { user: 'U0CAN', text: '<@U0BOT> selam', ts: '1733222333.000100' })).toMatchObject({ kind: 'room', text: 'selam' });
    expect(admitChannelMessage(ctx(), 'C0URUN', { bot_id: 'B0X', user: 'U0CAN', text: '<@U0BOT> selam', ts: '1733222333.000100' })).toEqual({ kind: 'ignore', why: 'bot' });
    expect(admitChannelMessage(ctx(), 'C0MUTED', { user: 'U0CAN', text: '<@U0BOT> selam', ts: '1733222333.000100' })).toEqual({ kind: 'ignore', why: 'muted' });
  });
});
