/**
 * Slack outbound (slack-izin-profili S3, criterion 10): every Slack Web API call lives in
 * `src/lib/slack/web.ts`; `send` takes only the four kinds and the right channel shapes; what goes
 * out is escaped (no `<!channel>`, no `<@U…>`; only an agent's own words keep their mentions), secrets (incl. `xapp-`) and the home path removed,
 * and a token rides only the Authorization header.
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { SlackWeb, type FetchLike } from '../../src/lib/slack/web.js';
import { escapeSlack, slackText, splitSlack } from '../../src/lib/slack/format.js';
import { redactSecrets } from '../../src/lib/telegram/format.js';
import { SLACK_BOT_SCOPES } from '../../src/lib/slack/contract.js';

const REPO = join(__dirname, '..', '..');
const BOT = `xoxb-${'1'.repeat(12)}-${'2'.repeat(12)}-abcdefghijklmnop`;
const APPTOK = `xapp-1-A0APP-${'3'.repeat(12)}-${'f'.repeat(32)}`;

function walk(dir: string, out: string[] = []): string[] {
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) { if (f !== 'node_modules') walk(p, out); } else if (/\.(ts|tsx|js|mjs)$/.test(f) && !f.endsWith('.test.ts')) out.push(p);
  }
  return out;
}

function fakeFetch(): { fetch: FetchLike; calls: { url: string; headers: Record<string, string>; body: URLSearchParams }[] } {
  const calls: { url: string; headers: Record<string, string>; body: URLSearchParams }[] = [];
  const fetch: FetchLike = async (url, init) => {
    calls.push({ url, headers: init.headers, body: new URLSearchParams(init.body ?? '') });
    return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ ok: true, ts: '1733222333.000100' }) };
  };
  return { fetch, calls };
}

describe('one Slack sender', () => {
  it('no slack.com/api outside src/lib/slack/web.ts (src and dashboard)', () => {
    const bad = [...walk(join(REPO, 'src')), ...walk(join(REPO, 'dashboard', 'src'))]
      .filter((f) => readFileSync(f, 'utf8').includes('slack.com/api'))
      .map((f) => relative(REPO, f).split(sep).join('/'))
      .filter((f) => f !== 'src/lib/slack/web.ts');
    expect(bad).toEqual([]);
  });

  it('chat.postMessage appears only inside SlackWeb.send', () => {
    const web = readFileSync(join(REPO, 'src/lib/slack/web.ts'), 'utf8');
    const at = [...web.matchAll(/'chat\.postMessage'/g)].map((m) => m.index!);
    const send = web.indexOf('  async send(');
    expect(at).toHaveLength(1);
    expect(at[0]).toBeGreaterThan(send);
  });
});

describe('SlackWeb.send', () => {
  it('refuses an unknown kind, a room kind to a DM and a DM line to a channel', async () => {
    const f = fakeFetch();
    const web = new SlackWeb({ fetch: f.fetch, home: '/Users/deniz' });
    expect(await web.send('broadcast' as never, BOT, 'C0URUN', 'x')).toBe(false);
    expect(await web.send('room-say', BOT, 'D0DM', 'x')).toBe(false);
    expect(await web.send('routine-post', BOT, 'U0CAN', 'x')).toBe(false);
    expect(await web.send('dm-line' as never, BOT, 'C0URUN', 'x')).toBe(false); // DMs are gone (slack-uye-botlari)
    expect(await web.send('room-say', BOT, 'C0URUN', 'x', { thread: 'not-a-ts' })).toBe(false);
    expect(f.calls).toHaveLength(0);
  });

  it('an agent\'s room-say keeps its mentions (a routine its person mentions) and resolves @Name from the channel (cached); a room-line never pings', async () => {
    const calls: string[] = [];
    const fetch: FetchLike = async (url, init) => {
      const method = url.slice('https://slack.com/api/'.length);
      calls.push(method);
      const body = new URLSearchParams(String(init.body ?? ''));
      if (method === 'conversations.members') return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ ok: true, members: ['U01', 'U02', 'U03'] }) };
      if (method === 'users.list') return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ ok: true, members: [
        { id: 'U01', name: 'mehmet', real_name: 'Mehmet Aslan', profile: { display_name: 'Mehmet' } },
        { id: 'U02', name: 'can.a', real_name: 'Can Ak' },
        { id: 'U03', name: 'can.b', real_name: 'Can Bal' }, // "Can" is two people: never guessed
        { id: 'U09', name: 'deniz', real_name: 'Deniz Kanal Dışı' }, // not in the channel
      ] }) };
      calls.push(`text:${body.get('text')}`);
      return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ ok: true, ts: '1733222333.000100' }) };
    };
    const web = new SlackWeb({ fetch, home: '/Users/deniz' });
    expect(await web.send('room-say', BOT, 'C0URUN', '<@U087FJ9FV5H> <!here> @Mehmet @Can @Can Bal @Deniz')).toBe(true);
    expect(calls).toContain('text:<@U087FJ9FV5H> <!here> <@U01> @Can <@U03> @Deniz');
    expect(await web.send('routine-post', BOT, 'C0URUN', '@mehmet aslan')).toBe(true);
    expect(calls).toContain('text:<@U01>');
    expect(await web.send('routine-post', BOT, 'C0URUN', '<!channel> <@U01>')).toBe(true);
    expect(calls).toContain('text:&lt;!channel&gt; <@U01>'); // a routine never pings the whole channel
    expect(calls.filter((c) => c === 'users.list')).toHaveLength(1); // cached per channel
    expect(await web.send('room-line', BOT, 'C0URUN', '<!channel> @Mehmet')).toBe(true);
    expect(calls).toContain('text:&lt;!channel&gt; @Mehmet');
  });

  it('a channel member users.list does not list (Slack Connect) is read by users.info; a name it shares tags no one; unreadable = no names', async () => {
    const make = (info: 'ok' | 'fail') => {
      const texts: string[] = [];
      const fetch: FetchLike = async (url, init) => {
        const method = url.slice('https://slack.com/api/'.length);
        const body = new URLSearchParams(String(init.body ?? ''));
        const json = (j: unknown) => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => j });
        if (method === 'conversations.members') return json({ ok: true, members: ['U01', 'U05', 'U06'] });
        if (method === 'users.list') return json({ ok: true, members: [{ id: 'U01', name: 'mehmet', real_name: 'Mehmet Aslan' }, { id: 'U06', name: 'zeynep', real_name: 'Zeynep Ak' }] });
        if (method === 'users.info') return info === 'ok' ? json({ ok: true, user: { name: 'mkaya', real_name: 'Mehmet Kaya' } }) : json({ ok: false, error: 'user_not_found' });
        texts.push(String(body.get('text')));
        return json({ ok: true, ts: '1733222333.000100' });
      };
      return { web: new SlackWeb({ fetch, home: '/Users/deniz' }), texts };
    };
    const a = make('ok');
    expect(await a.web.send('room-say', BOT, 'C0URUN', '@Mehmet @Zeynep @Mehmet Kaya')).toBe(true);
    expect(a.texts).toEqual(['@Mehmet <@U06> <@U05>']);
    const b = make('fail');
    expect(await b.web.send('room-say', BOT, 'C0URUN', '@Zeynep')).toBe(true);
    expect(b.texts).toEqual(['@Zeynep']);
  });

  it('a room-line escapes <!channel> and <@U…>, redacts an xapp- and a xoxb- token, scrubs the home path; the token only in the header', async () => {
    const f = fakeFetch();
    const web = new SlackWeb({ fetch: f.fetch, home: '/Users/deniz' });
    const ok = await web.send('room-line', BOT, 'C0URUN', `<!channel> <@U0CAN> bak: ${APPTOK} ${BOT} /Users/deniz/notes.md`, { thread: '1733222333.000100' });
    expect(ok).toBe(true);
    const c = f.calls[0];
    expect(c.url).toBe('https://slack.com/api/chat.postMessage');
    expect(c.headers.Authorization).toBe(`Bearer ${BOT}`);
    const text = c.body.get('text')!;
    expect(text).toContain('&lt;!channel&gt; &lt;@U0CAN&gt;');
    expect(text).not.toContain('<!channel>');
    expect(text).not.toContain(APPTOK);
    expect(text).not.toContain(BOT);
    expect(text).not.toContain('/Users/deniz');
    expect(text).toContain('~/notes.md');
    expect(c.body.get('thread_ts')).toBe('1733222333.000100');
    expect(c.body.get('username')).toBeNull(); // each agent speaks as its own app
    expect(c.body.get('unfurl_links')).toBe('false');
    expect(c.url + c.body.toString()).not.toContain(BOT.slice(5));
  });

  it('an error never carries a token', async () => {
    const web = new SlackWeb({ fetch: async () => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => ({ ok: false, error: `bad ${APPTOK}` }) }) });
    const r = await web.authTest(BOT);
    expect(r.ok).toBe(false);
    expect(JSON.stringify(r)).not.toContain(APPTOK);
  });
});

describe('format', () => {
  it('redactSecrets knows xapp-', () => {
    expect(redactSecrets(`token ${APPTOK}`)).not.toContain(APPTOK);
  });
  it('redactSecrets knows the configuration tokens (xoxe.xoxp- and xoxe-)', () => {
    const access = `xoxe.xoxp-1-${'A'.repeat(30)}`;
    const refresh = `xoxe-1-${'B'.repeat(30)}`;
    const out = redactSecrets(`a ${access} r ${refresh}`);
    expect(out).not.toContain('A'.repeat(30));
    expect(out).not.toContain('B'.repeat(30));
  });
  it('only **bold** and an http(s) link come back as markup', () => {
    expect(slackText('**DAU** [rapor](https://x.example/r) [kötü](javascript:alert(1))', { home: '/nohome' }))
      .toBe('*DAU* <https://x.example/r|rapor> [kötü](javascript:alert(1))');
    expect(escapeSlack('a & <b>')).toBe('a &amp; &lt;b&gt;');
  });
  it('splits long text below the limit, never inside an escape', () => {
    const t = `${'a'.repeat(3497)}&amp;${'b'.repeat(100)}`;
    const parts = splitSlack(t);
    expect(parts.every((p) => p.length <= 3500)).toBe(true);
    expect(parts.join('')).toBe(t);
    expect(parts[1].startsWith('&amp;')).toBe(true);
  });
});

describe('SlackWeb.react (the owner\'s own room message: 👀 instead of "Tamam, bakıyorum.")', () => {
  const answering = (body: Record<string, unknown>) => {
    const calls: { url: string; body: URLSearchParams }[] = [];
    const fetch: FetchLike = async (url, init) => {
      calls.push({ url, body: new URLSearchParams(String(init.body ?? '')) });
      return { ok: true, status: 200, headers: { get: () => null }, json: async () => body };
    };
    return { fetch, calls };
  };

  it('puts the named reaction on the channel message by its ts', async () => {
    const f = answering({ ok: true });
    const web = new SlackWeb({ fetch: f.fetch });
    expect(await web.react(BOT, 'C0URUN', '1733222333.000100', 'eyes')).toBe(true);
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0].url.endsWith('/reactions.add')).toBe(true);
    expect(f.calls[0].body.get('channel')).toBe('C0URUN');
    expect(f.calls[0].body.get('timestamp')).toBe('1733222333.000100');
    expect(f.calls[0].body.get('name')).toBe('eyes');
  });

  it('an app installed before reactions:write answers false (the caller says the line instead); one already there counts', async () => {
    expect(await new SlackWeb({ fetch: answering({ ok: false, error: 'missing_scope' }).fetch }).react(BOT, 'C0URUN', '1733222333.000100', 'eyes')).toBe(false);
    expect(await new SlackWeb({ fetch: answering({ ok: false, error: 'already_reacted' }).fetch }).react(BOT, 'C0URUN', '1733222333.000100', 'eyes')).toBe(true);
  });

  it('refuses a DM, a bad ts or a bad name without calling Slack', async () => {
    const f = answering({ ok: true });
    const web = new SlackWeb({ fetch: f.fetch });
    expect(await web.react(BOT, 'D0DM', '1733222333.000100', 'eyes')).toBe(false);
    expect(await web.react(BOT, 'C0URUN', 'x', 'eyes')).toBe(false);
    expect(await web.react(BOT, 'C0URUN', '1733222333.000100', ':eyes:')).toBe(false);
    expect(f.calls).toEqual([]);
  });

  it('the app asks for reactions:write', () => {
    expect(SLACK_BOT_SCOPES).toContain('reactions:write');
  });
});
