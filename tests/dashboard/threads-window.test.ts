/**
 * Threads phase 1, W2 (the UI): criteria 1, 3, 12 (the UI side), 14 and 16's pinned parts.
 * The pure model (`threadsModel.ts`) is driven for real; the mounts (the drawer row, the window,
 * the Composer reuse, the owner-key writes) are pinned on their source, the way
 * owner-reach-mounts.test.ts does. Fictional projects, agents and channels only (synthetic
 * fixtures pattern): "Orchard", "Lighthouse", agents "Quill" and "Ledger".
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  channelErrorKey, channelNameError, channelPurposeError, columnCounts, detailPath, EMPTY_FILTERS, feedPath,
  filterOptions, handedLine, isHidden, kindLabel, mentionRows, mentionsIn, openedOn, openQuestions, questionStates, phoneBack, phoneChannelChips, postChannel,
  replyFoot, rowsAsPeerMentions, sayMentions, streamItems, threadsLines, threadsReplyCount, threadsRowState,
  bindIntent, intentFor, PENDING_INTENT_MS, sayErrorKey, selectionGone, threadsCountLabel, withCreatedChannel,
  type ChannelSummary, type FeedHanded, type FeedPost, type ThreadDetail, type ThreadTarget,
} from '../../dashboard/src/components/threads/threadsModel.js';
import { threadsByAgent } from '../../dashboard/src/components/threads/phoneThreadsModel.js';
import { mentionWords, postAsData, threadsBody, withMentionChips } from '../../dashboard/src/components/threads/threadsBody.js';
import { marked } from 'marked';

const here = fileURLToPath(new URL('.', import.meta.url));
const src = (rel: string) => readFileSync(join(here, '../../dashboard/src', rel), 'utf8');

/** The English strings the window uses, by key (a stand-in translator for the pure functions). */
const EN: Record<string, string> = {
  'threads.day.today': 'Today',
  'threads.day.yesterday': 'Yesterday',
  'threads.handed.job': 'Handed to {name} as a job',
  'threads.handed.fyi': 'Sent to {name} as FYI',
  'threads.handed.onIt': 'on it',
  'threads.handed.answered': 'answered',
  'threads.handed.refused': 'refused',
  'threads.from.global': 'Global team',
  'threads.from.team': '{project} team',
  'threads.mention.superWhere': "{project}'s Super Agent · wakes even when {project} is closed",
  'threads.mention.globalWhere': 'Global team, runs in {project}',
  'threads.mention.inThread': 'in this thread',
};
const t = (k: string) => EN[k] ?? k;

function post(over: Partial<FeedPost> = {}): FeedPost {
  return {
    ref: 'Orchard:_super:2026-12-06T10:00:00.000Z',
    project: 'Orchard',
    author: { kind: 'super', slug: '_super', name: 'Super Agent' },
    source: 'post',
    title: 'Release notes are ready',
    body: 'Six screenshots attached.',
    priority: 'normal',
    postKind: 'announcement',
    channel: null,
    channelArchived: false,
    at: '2026-12-06T10:00:00.000Z',
    unread: false,
    replies: [],
    handed: [],
    last: '2026-12-06T10:00:00.000Z',
    lastId: '00000000a_00abcd',
    ...over,
  };
}

const local = (y: number, mo: number, d: number, h: number, mi = 0) => new Date(y, mo - 1, d, h, mi).toISOString();

describe('the drawer row (criterion 1)', () => {
  it('shows the server count, neutral; warning-tinted only while a Priority post is unread', () => {
    expect(threadsRowState(null)).toEqual({ count: null, hot: false });
    expect(threadsRowState({ count: 0, priority: true })).toEqual({ count: null, hot: false });
    expect(threadsRowState({ count: 4, priority: false })).toEqual({ count: 4, hot: false });
    expect(threadsRowState({ count: 4, priority: true })).toEqual({ count: 4, hot: true });
  });

  it('sits directly under Global team and opens the Threads window', () => {
    const drawer = src('components/layout/newshell/ChatDrawer.tsx');
    const global = drawer.indexOf('<GlobalTeamRow');
    const threads = drawer.indexOf('<ThreadsRow');
    expect(global).toBeGreaterThan(0);
    expect(threads).toBeGreaterThan(global);
    // Nothing between the two rows but the Global team row's own close.
    expect(drawer.slice(global, threads)).not.toMatch(/ns-dr-sec|drawer-relations|drawer-history/);
    const chrome = src('components/layout/WindowChrome.tsx');
    expect(chrome).toMatch(/onThreads=\{openThreads\}/);
    expect(chrome).toMatch(/<ThreadsInstance shown=\{threadsShown\} nonce=\{threadsNonce\} onExit=\{leaveThreads\}/);
  });

  it('reads the count from GET /api/threads/unread, the one unread rule, and never allThreadUnread', () => {
    const hook = src('hooks/useThreads.ts');
    expect(hook).toMatch(/api\.get<UnreadSummary>\('\/threads\/unread'\)/);
    expect(hook).not.toMatch(/allThreadUnread|unreadTotal/);
    const row = src('components/layout/newshell/ThreadsRow.tsx');
    expect(row).toMatch(/useThreadsUnread\(\)/);
    expect(row).toMatch(/data-testid="drawer-threads"/);
  });

  it('a project move, the Global team window and Threads exclude each other', () => {
    const chrome = src('components/layout/WindowChrome.tsx');
    expect(chrome).toMatch(/isActive=\{p\.vault === activeVault && !globalShown && !threadsShown\}/);
    const steps = chrome.match(/setGlobalShown\(false\);\n\s+setThreadsShownState\(false\);/g) ?? [];
    expect(steps.length).toBeGreaterThanOrEqual(5);
  });
});

describe('the window bridge carries the owner key (build note, criterion 11 from the UI)', () => {
  const hook = src('hooks/useThreads.ts');
  it('every threads POST is an owner POST through the app client', () => {
    expect(hook).toMatch(/api\.ownerPost<[^>]*>\('\/threads\/read'/);
    expect(hook).toMatch(/api\.ownerPost<[\s\S]*?>\('\/threads\/say'/);
    expect(hook).toMatch(/api\.ownerPost<[\s\S]*?>\('\/threads\/channels'/);
    expect(hook).not.toMatch(/api\.post\(/);
    expect(hook).not.toMatch(/fetch\(/);
  });
  it('no Threads component writes around the hook', () => {
    for (const f of [
      'components/threads/ThreadsInstance.tsx', 'components/threads/ChannelDialog.tsx', 'components/threads/ChannelList.tsx',
      'components/threads/FeedFilters.tsx', 'components/threads/MentionPicker.tsx', 'components/threads/ChannelHeader.tsx',
    ]) {
      const code = src(f);
      expect(code, f).not.toMatch(/api\.(post|ownerPost)\(|fetch\(/);
    }
    // One send box for the thread and the channel: it writes only through the hook.
    const box = src('components/threads/ThreadSendBox.tsx');
    expect(box).toMatch(/useThreadSay/);
    expect(src('components/threads/ThreadPanel.tsx')).toMatch(/<ThreadSendBox place=\{\{ ref: threadRef \}\}/);
    expect(src('components/threads/ChannelComposer.tsx')).toMatch(/<ThreadSendBox place=\{\{ channel: /);
    for (const f of [
      'components/threads/ThreadPanel.tsx', 'components/threads/ThreadsFeed.tsx', 'components/threads/ThreadMessage.tsx',
      'components/threads/ThreadSendBox.tsx', 'components/threads/ChannelComposer.tsx',
    ]) {
      expect(src(f), f).not.toMatch(/api\.(post|ownerPost)\(|fetch\(/);
    }
    // The old homes still export the Threads parts (nothing that imported them breaks).
    expect(src('components/agents/AgentThreadPanel.tsx')).toMatch(/export \{ ThreadsThreadPanel \} from '\.\.\/threads\/ThreadPanel';/);
    expect(src('components/agents/AgentsFeed.tsx')).toMatch(/export \{ ThreadsFeed, threadRowAuthor \} from '\.\.\/threads\/ThreadsFeed';/);
    expect(src('components/agents/AgentMessage.tsx')).toMatch(/export \{ ThreadPostMessage, type ThreadRowAuthor \} from '\.\.\/threads\/ThreadMessage';/);
  });
  it('the window is the GlobalTeamInstance pattern: its own query client, shown, nonce, onExit', () => {
    const win = src('components/threads/ThreadsInstance.tsx');
    expect(win).toMatch(/createInstanceQueryClient\(\)/);
    expect(win).toMatch(/registerInstanceClient\(queryClient\)/);
    // A phone tab's page is shown and hidden by the home's tab page (its slide needs it drawn).
    expect(win).toMatch(/hidden=\{tab \? undefined : !shown\} inert=\{tab \? undefined : !shown\}/);
    expect(win).toMatch(/data-testid="threads-instance"/);
  });
});

describe('the feed (criteria 2, 4, 14)', () => {
  it('newest at the bottom, a day divider per day and one New line above the first unread post', () => {
    const now = new Date(local(2026, 12, 6, 18));
    const posts = [
      post({ ref: 'a', at: local(2026, 12, 6, 16, 41), unread: true }),
      post({ ref: 'b', at: local(2026, 12, 6, 11, 5), unread: true }),
      post({ ref: 'c', at: local(2026, 12, 5, 18), unread: false }),
    ];
    const items = streamItems(posts, now, t);
    expect(items.map((i) => (i.kind === 'post' ? i.post.ref : i.kind === 'day' ? `day:${i.label}` : 'NEW'))).toEqual([
      'day:Yesterday', 'c', 'day:Today', 'NEW', 'b', 'a',
    ]);
  });

  it('a post shows under its channel only while the channel is active; otherwise All only', () => {
    const channels: ChannelSummary[] = [
      { id: 'engineering', name: 'Engineering', purpose: 'Code and releases', archived: false, unread: 2 },
      { id: 'design', name: 'Design', purpose: 'Screens', archived: true, unread: 0 },
    ];
    expect(postChannel(post({ channel: 'engineering' }), channels)?.id).toBe('engineering');
    expect(postChannel(post({ channel: 'design' }), channels)).toBeNull();
    expect(postChannel(post({ channel: 'nowhere' }), channels)).toBeNull();
    expect(postChannel(post({ channel: null }), channels)).toBeNull();
    expect(columnCounts({ count: 4, priority: false, channels })).toEqual({ all: 4, archived: 1 });
  });

  it('filters are the server\'s: the query string carries channel, unread, priority, project, from', () => {
    expect(feedPath('all', EMPTY_FILTERS)).toBe('/threads');
    expect(feedPath('engineering', { ...EMPTY_FILTERS, unreadOnly: true })).toBe('/threads?channel=engineering&unread=1');
    expect(feedPath('all', { unreadOnly: false, priorityOnly: true, project: 'Orchard', from: 'super:_super' }))
      .toBe('/threads?priority=1&project=Orchard&from=super%3A_super');
    expect(detailPath('Orchard:_super:2026-12-06T10:00:00.000Z')).toBe('/threads/Orchard%3A_super%3A2026-12-06T10%3A00%3A00.000Z');
  });

  it('From and Project offer what the feed holds', () => {
    const opts = filterOptions([
      post(),
      post({ ref: 'x', project: 'Lighthouse', author: { kind: 'member', slug: 'quill', name: 'Quill' } }),
      post({ ref: 'y', project: 'Lighthouse', author: { kind: 'member', slug: 'quill', name: 'Quill' } }),
    ]);
    expect(opts.from).toEqual([{ id: 'agent:quill@Lighthouse', label: 'Quill' }, { id: 'super:_super@Orchard', label: 'Super Agent · Orchard' }]);
    expect(opts.project.map((p) => p.id)).toEqual(['Lighthouse', 'Orchard']);
  });

  it('From lists each agent once, whichever automation it ran as; a project only when two share a name', () => {
    const run = (ref: string, slug: string, agent: string, name: string, project = 'Orchard') =>
      post({ ref, project, author: { kind: 'run', slug, agent, name } });
    const opts = filterOptions([
      run('a', 'darwin-night', 'darwin', 'Doc'),
      run('b', 'darwin-morning', 'darwin', 'Doc'),
      post({ ref: 'c', author: { kind: 'member', slug: 'darwin', name: 'Doc' } }),
      run('d', 'muse-1', 'muse', 'Muse', 'Lighthouse'),
      run('e', 'muse-2', 'muse', 'Muse', 'Lighthouse'),
      run('f', 'muse-3', 'muse', 'Muse', 'Lighthouse'),
      post({ ref: 'g', project: 'Orchard', author: { kind: 'member', slug: 'muse', name: 'Muse' } }),
      post({ ref: 'h', author: { kind: 'run', slug: 'plain', name: 'Plain digest' } }),
    ]);
    expect(opts.from).toEqual([
      { id: 'agent:darwin@Orchard', label: 'Doc' },
      { id: 'agent:muse@Lighthouse', label: 'Muse · Lighthouse' },
      { id: 'agent:muse@Orchard', label: 'Muse · Orchard' },
      { id: 'run:plain@Orchard', label: 'Plain digest' },
    ]);
  });

  it('a vault that failed to read shows its own line with Retry; the others still render', () => {
    const feed = src('components/threads/ThreadsFeed.tsx');
    expect(feed).toMatch(/failed\.map\(\(v\) =>/);
    expect(feed).toMatch(/data-testid="threads-failed-retry"/);
    const en = src('context/I18nContext.tsx');
    expect(en).toContain(`"threads.failed": "{project}'s threads couldn't load"`);
    expect(en).toContain('"threads.retry": "Retry"');
  });

  it('the replies line counts what is shown; a hidden line counts for nobody', () => {
    const p = post({
      replies: [
        { hidden: true, line: 'An answer from a project not on this phone' },
        { ref: 'r1', project: 'Lighthouse', author: { kind: 'member', slug: 'ledger', name: 'Ledger' }, id: '1', at: '2026-12-06T14:31:00.000Z', text: 'done', entries: [] },
      ],
    });
    expect(replyFoot(p)).toEqual({ count: 1, faces: ['Ledger'], lastAt: '2026-12-06T14:31:00.000Z' });
  });

  it('the replies line counts his own words too, as the thread does (drawing 2: MN in the faces)', () => {
    const p = post({
      replies: [
        { ref: 'r1', project: 'Lighthouse', author: { kind: 'member', slug: 'ledger', name: 'Ledger' }, id: '1', at: '2026-12-06T14:31:00.000Z', text: 'done', entries: [] },
      ],
      said: [{ kind: 'owner', at: '2026-12-06T14:20:00.000Z' }],
    });
    expect(replyFoot(p, 'You')).toEqual({ count: 2, faces: ['Ledger', 'You'], lastAt: '2026-12-06T14:31:00.000Z' });
  });
});

describe('a post is data (C1)', () => {
  /** Every html token marked's own lexer finds in `md`, whole and block by block. */
  const rawTags = (md: string): string[] => {
    const out: string[] = [];
    const walk = (t: { type: string; raw: string; tokens?: unknown[]; items?: unknown[] }) => {
      if (t.type === 'html') out.push(t.raw);
      for (const k of [...(t.tokens ?? []), ...(t.items ?? [])]) walk(k as never);
    };
    for (const t of marked.lexer(md)) walk(t as never);
    return out;
  };
  it('the body keeps markdown and shows raw HTML as text, code untouched', () => {
    expect(postAsData('**bold** <script>x</script> a < b')).toBe('**bold** &lt;script>x&lt;/script> a < b');
    expect(postAsData('`<b>` and\n```\n<div>\n```')).toBe('`<b>` and\n```\n<div>\n```');
    expect(postAsData('plain words, no tags')).toBe('plain words, no tags');
  });
  it('marked decides what is code, not a regex: the review bypasses stay text', () => {
    // A ~~~ pair in the middle of a line is not a fence: the tag inside is still a tag to marked.
    const midLine = 'look ~~~<style>.app{display:none}</style>~~~ here';
    // A backslash before a backtick is a plain backtick: no code span opens around the tag.
    const escapedTick = 'see \\`<img src=x>\\` now';
    // A "fence" that is not one: ``` mid-line, then a block tag on the next line.
    const fakeFence = '`<b>` and ```\n<div>\n```';
    // A block tag at the start of a line, and an indented one inside a list.
    const block = '<div style="position:fixed;inset:0">cover</div>';
    const listed = '- item\n\n  <iframe src="x"></iframe>';
    for (const md of [midLine, escapedTick, fakeFence, block, listed]) {
      const out = postAsData(md);
      expect(rawTags(out), md).toEqual([]);
      expect(out, md).toContain('&lt;');
    }
    expect(postAsData(fakeFence)).toContain('`<b>`');
    expect(threadsBody(midLine)).not.toMatch(/<style/i);
  });
  it('the title is plain text and the body is made safe in ONE place, the row\'s content', () => {
    const msg = src('components/threads/ThreadMessage.tsx');
    const block = msg.slice(msg.indexOf('export function ThreadContent'));
    expect(block).toMatch(/\{title && <div className="th-title"[^>]*>\{title\}<\/div>\}/);
    expect(block).toMatch(/useMemo\(\(\) => attachedIn\(body\), \[body\]\);/);
    expect(block).toMatch(/const shown = useMemo\(\(\) => threadsBody\(text, mentions\), \[text, mentions\]\);/);
    // Every word of a post reaches the preview through `words`, and only as `threadsBody` made it.
    expect(block).toMatch(/<MarkdownPreview content=\{content\} \/>/);
    expect(block.match(/words\((?!shown\)|threadsBody\()/g)).toBeNull();
    expect(block).not.toMatch(/dangerouslySetInnerHTML/);
    // Callers hand the body as written; no caller escapes on its own (one place, every surface).
    expect(src('components/threads/ThreadsFeed.tsx')).toMatch(/body=\{post\.body\}/);
    const panel = src('components/threads/ThreadPanel.tsx');
    for (const b of ['body={asked ? asked.rest : post.body}', 'body={l.text}', 'body={r.text}']) expect(panel).toContain(b);
    for (const f of ['components/threads/ThreadsFeed.tsx', 'components/threads/ThreadPanel.tsx']) {
      expect(src(f), f).not.toMatch(/threadsBody\(|postAsData\(|withMentionChips\(/);
    }
    // The regex split is gone from the model.
    expect(src('components/threads/threadsModel.ts')).not.toMatch(/noRawHtml|```\[\\s\\S\]/);
  });
});

describe('the thread panel (criteria 7-9 from the UI)', () => {
  const targets: ThreadTarget[] = [
    { target: 'global:quill', kind: 'global', name: 'Quill', project: 'Orchard', group: 'global', available: true },
    { target: 'member:Lighthouse/ledger', kind: 'member', name: 'Ledger', project: 'Lighthouse', group: 'team', available: true },
    { target: 'super:Lighthouse', kind: 'super', name: 'Super Agent', project: 'Lighthouse', group: 'super', available: false, reason: "Lighthouse's Super Agent is off" },
    { target: 'super:Orchard', kind: 'super', name: 'Super Agent', project: 'Orchard', group: 'thread', available: true },
  ];

  it('the rows keep one order and one token each: this thread, Super Agents, team, global team', () => {
    const rows = mentionRows(targets, t);
    expect(rows.map((r) => r.target)).toEqual(['super:Orchard', 'super:Lighthouse', 'member:Lighthouse/ledger', 'global:quill']);
    expect(rows.map((r) => r.token)).toEqual(['SuperAgent-Orchard', 'SuperAgent-Lighthouse', 'Ledger', 'Quill']);
    expect(rows[0].where).toBe("Orchard's Super Agent · wakes even when Orchard is closed · in this thread");
    expect(rows[1].where).toBe("Lighthouse's Super Agent is off");
    expect(rows[2].where).toBe('Lighthouse team');
    expect(rows[3].where).toBe('Global team, runs in Orchard');
    // Tokens are what the Composer writes: no whitespace.
    for (const r of rows) expect(r.token).not.toMatch(/\s/);
  });

  it('two members with one name get the project in their token', () => {
    const rows = mentionRows([
      { target: 'member:Orchard/ledger', kind: 'member', name: 'Ledger', project: 'Orchard', group: 'team', available: true },
      { target: 'member:Lighthouse/ledger', kind: 'member', name: 'Ledger', project: 'Lighthouse', group: 'team', available: true },
    ], t);
    expect(rows.map((r) => r.token)).toEqual(['Ledger-Orchard', 'Ledger-Lighthouse']);
  });

  it('the rows ride the Composer\'s own mention shape', () => {
    const peers = rowsAsPeerMentions(mentionRows(targets, t));
    expect(peers[0]).toMatchObject({ vault: 'SuperAgent-Orchard', agent: 'super:Orchard' });
  });

  it('say carries each named target once with the chosen intent; an unavailable one is refused', () => {
    const rows = mentionRows(targets, t);
    expect(mentionsIn('@Ledger and @quill, then @Ledger again', rows).map((r) => r.target)).toEqual(['member:Lighthouse/ledger', 'global:quill']);
    expect(sayMentions('@Ledger run it', rows, 'job')).toEqual({ mentions: [{ target: 'member:Lighthouse/ledger', intent: 'job' }], refused: null });
    expect(sayMentions('@Quill note this', rows, 'fyi').mentions).toEqual([{ target: 'global:quill', intent: 'fyi' }]);
    expect(sayMentions('@SuperAgent-Lighthouse look', rows, 'job').refused?.target).toBe('super:Lighthouse');
    expect(sayMentions('plain reply', rows, 'job')).toEqual({ mentions: [], refused: null });
  });

  it('an @word that names no one, or any @word before the targets load, stops the send', () => {
    const rows = mentionRows(targets, t);
    expect(sayMentions('@Harbor look at this', rows, 'job')).toEqual({ mentions: [], refused: null, unknown: 'Harbor' });
    expect(sayMentions('@Ledgr typo', rows, 'job').unknown).toBe('Ledgr');
    expect(sayMentions('@Ledger run it', [], 'job', false).unknown).toBe('Ledger');
    expect(sayMentions('@Ledger run it', rows, 'job', false).unknown).toBe('Ledger');
    // Code and e-mail addresses are not mentions.
    expect(sayMentions('see `@nobody` and mail a@b.co', rows, 'job')).toEqual({ mentions: [], refused: null });
    expect(mentionWords('hi @Ledger, and @Quill.')).toEqual(['Ledger', 'Quill']);
    const box = src('components/threads/ThreadSendBox.tsx');
    expect(box).toMatch(/sayMentions\(withoutQuotes\(text\), live\.current\.rows, intent, live\.current\.loaded\)/);
    expect(box).toMatch(/if \(unknown !== undefined \|\| refused \|\| held\) \{[\s\S]*?return false;/);
  });

  it('the chosen intent is bound to the message and rides every say, a plain reply too', () => {
    const now = 1_000_000;
    const fyi = bindIntent('fyi', '  note the rule  ', now);
    expect(fyi).toEqual({ intent: 'fyi', draft: 'note the rule', at: now });
    // Delivered later (an upload held the send): still FYI, the message is the one it was bound to.
    expect(intentFor('note the rule\n\n[image: shot.png]', fyi, now + 5_000)).toBe('fyi');
    // Another message, a stale binding, an empty box or Send: job.
    expect(intentFor('something else', fyi, now + 1)).toBe('job');
    expect(intentFor('note the rule', fyi, now + PENDING_INTENT_MS + 1)).toBe('job');
    expect(bindIntent('fyi', '   ', now)).toBeNull();
    expect(bindIntent('job', 'x', now)).toBeNull();
    const box = src('components/threads/ThreadSendBox.tsx');
    // The place (a post's ref, or his channel) rides with the text and the bound intent.
    expect(box).toMatch(/const \{ place: sentTo, title: where, about: post \} = live\.current;/);
    expect(box).toMatch(/const m: SentMessage = \{ text, place: sentTo, where, [^\n]*intent, mentions: named \};\s*deliver\(\{ \.\.\.m, id: sendStarted\(scratchId, m\) \}/);
    expect(box).toMatch(/say\.mutateAsync\(\{ \.\.\.m\.place, sayId: m\.id, text: m\.text, intent: m\.intent, /);
    expect(box).toMatch(/pendingRef\.current = bindIntent\(intent, composer\.host\.getModel\(\)\.draft, Date\.now\(\)\);/);
    // No ref reset right after the press: the old bug read 'job' back once an upload finished.
    expect(box).not.toMatch(/disc\?\.click\(\);\s*\n\s*\w+Ref\.current = 'job'/);
    expect(src('hooks/useThreads.ts')).toMatch(/say: \(body: \(\{ ref: string \} \| \{ channel: string \| null \}\) & \{ sayId\?: string; text: string; intent: HandoffIntent;/);
  });

  it('a refused say is shown in his language, by its code', () => {
    expect(sayErrorKey({ code: 'body_too_long' })).toBe('threads.say.tooLong');
    expect(sayErrorKey({ code: 'phone_unavailable' })).toBe('threads.say.phone');
    expect(sayErrorKey({ code: 'reply_unavailable' })).toBe('threads.say.noReply');
    expect(sayErrorKey(new Error('Internal English'))).toBe('threads.say.failed');
    expect(src('components/threads/ThreadSendBox.tsx')).toMatch(/sendFailed\(m\.id, sayErrorKey\(err\)\)/);
  });

  it('the hand-off line reads "Handed to … as a job · on it hh:mm · answered hh:mm"', () => {
    const h: FeedHanded = {
      id: 'h1', target: 'super:Lighthouse', intent: 'job', at: local(2026, 12, 6, 14, 0), state: 'answered',
      events: [
        { event: 'queued', at: local(2026, 12, 6, 14, 0), line: 'queued', id: 'e1' },
        { event: 'on-it', at: local(2026, 12, 6, 14, 2), line: 'on it', id: 'e2' },
        { event: 'answered', at: local(2026, 12, 6, 14, 20), line: 'answered', id: 'e3' },
      ],
    };
    expect(handedLine(h, t)).toBe('Handed to Super Agent · Lighthouse as a job · on it 14:02 · answered 14:20');
    expect(handedLine({ ...h, intent: 'fyi', events: [] }, t, [{ target: 'super:Lighthouse', kind: 'super', name: 'Super Agent', project: 'Lighthouse', group: 'super', available: true }]))
      .toBe('Sent to Super Agent · Lighthouse as FYI');
    expect(handedLine({ ...h, events: [{ event: 'refused', at: h.at, line: "Lighthouse's Super Agent is off", id: 'e4' }] }, t))
      .toBe("Handed to Super Agent · Lighthouse as a job · refused: Lighthouse's Super Agent is off");
  });

  it('under a post: his words, replies and hand-off lines in time order; hidden lines last and uncounted', () => {
    const detail: ThreadDetail = {
      post: post(),
      entries: [
        { id: 'p', runId: 'r', kind: 'agent', at: '2026-12-06T10:00:00.000Z', text: 'post', via: 'super', title: 'Release notes are ready' },
        { id: 'u', runId: 'r', kind: 'user', at: '2026-12-06T10:05:00.000Z', text: 'Nice. @Ledger check Lighthouse too', via: 'dashboard', handoffs: [{ id: 'h1', target: 'member:Lighthouse/ledger', intent: 'job' }] },
        { id: 's', runId: 'r', kind: 'system', at: '2026-12-06T10:06:00.000Z', text: '', via: 'super', handoff: 'h1' },
      ],
      replies: [
        { ref: 'Lighthouse:ledger:2026-12-06T10:20:00.000Z', project: 'Lighthouse', author: { kind: 'member', slug: 'ledger', name: 'Ledger' }, id: 'x', at: '2026-12-06T10:20:00.000Z', text: 'Checked.', entries: [] },
        { hidden: true, line: 'An answer from a project not on this phone' },
      ],
      handed: [
        { id: 'h1', target: 'member:Lighthouse/ledger', intent: 'job', at: '2026-12-06T10:05:30.000Z', state: 'answered', events: [] },
      ],
    };
    const lines = threadsLines(detail);
    expect(lines.map((l) => l.kind)).toEqual(['owner', 'handed', 'reply', 'hidden']);
    expect(threadsReplyCount(lines)).toBe(2);
    expect(isHidden(detail.replies[1])).toBe(true);

    // An answer and its hand-off line from the same unexposed project: one muted line, not two.
    const twice = threadsLines({ ...detail, handed: [...detail.handed, { hidden: true, line: 'An answer from a project not on this phone' }] });
    expect(twice.filter((l) => l.kind === 'hidden')).toHaveLength(1);
  });

  it('the text box is the chat\'s real Composer, its @ menu fed by the thread\'s targets, with a Send ▾ menu', () => {
    const panel = src('components/threads/ThreadPanel.tsx');
    const box = src('components/threads/ThreadSendBox.tsx');
    const block = box.slice(box.indexOf('export function ThreadSendBox'));
    expect(box).toMatch(/import \{ Composer \} from '\.\.\/sleepy\/chat\/Composer';/);
    expect(block).toMatch(/<Composer\b/);
    expect(block).toMatch(/mentions=\{mentions\.mentions\}/);
    expect(block).toMatch(/data-testid="threads-send-job"/);
    expect(block).toMatch(/data-testid="threads-send-fyi"/);
    expect(block).toMatch(/sendWith\('fyi'\)/);
    // The FYI press goes through the Composer's own send disc, never a second submit path.
    expect(box).toMatch(/const SEND_DISC = '\.chat-cmp-send:not\(\.is-stop\):not\(\.pg-rec-send\)';/);
    expect(block).toMatch(/querySelector<HTMLButtonElement>\(SEND_DISC\)/);
    // The phone (glass): the box is the phone chat's box (`data-phone-cmp`), no Mac caret, and
    // Send ▾ opens on a long press of the send arrow, whose closing click never also sends.
    expect(block).toMatch(/data-phone-cmp=\{glass \? 'true' : undefined\}/);
    expect(block).toMatch(/\{!glass && <button type="button" className=\{`th-sendcar/);
    expect(block).toMatch(/setTimeout\(\(\) => \{\s*swallowRef\.current = true;\s*setMenuOpen\(true\);/);
    // The disc sends on pointerup, so the lift of a long press is stopped before it reaches it.
    expect(block).toMatch(/root\.addEventListener\('pointerup', lift, true\)/);
    expect(block).toMatch(/swallowRef\.current && disc\(e\)\) e\.stopPropagation\(\)/);
    const phoneCss = src('components/phone/phoneChat.css');
    expect(phoneCss).toMatch(/body\[data-phone-glass\] \[data-phone-cmp\] \.chat-cmp \{|body\[data-phone-glass\] \[data-phone-cmp\] \.chat-cmp,/);
    // Opening it marks the post read, and the count is refetched without a reload.
    expect(panel).toMatch(/markReadRef\.current\(\{ ref: threadRef, lastId \}\)/);
    const hook = src('hooks/useThreads.ts');
    expect(hook).toMatch(/invalidateQueries\(\{ queryKey: \['threads'\] \}\)/);
    expect(hook).toMatch(/announceThreadsChanged\(\)/);
    // Hub-bound since yeniden-indirme-kok: the change hub re-reads it when `threads` moves, no own poll.
    expect(hook).not.toMatch(/refetchInterval: THREADS_POLL_MS/);
  });

  it('agentsChannelHost stays shared: TeamConversation still uses it, the panel reuses useAgentThreadHost', () => {
    expect(src('components/aiteam/TeamConversation.tsx')).toMatch(/useAgentThreadHost/);
    expect(src('components/threads/ThreadSendBox.tsx')).toMatch(/useAgentThreadHost\(\{ slug: 'threads'/);
  });
});

describe('channels (criterion 3)', () => {
  it('the dialog checks C9 before the server: one line, ≤ 40 / ≤ 120, no control characters', () => {
    expect(channelNameError('')).toBe('threads.dialog.nameEmpty');
    expect(channelNameError('Design')).toBeNull();
    expect(channelNameError('x'.repeat(41))).toBe('threads.dialog.nameLong');
    expect(channelNameError('a\u0007b')).toBe('threads.dialog.nameControl');
    expect(channelPurposeError('Screens and brand')).toBeNull();
    expect(channelPurposeError('y'.repeat(121))).toBe('threads.dialog.purposeLong');
  });
  it('409 channel_exists is shown inline by its code', () => {
    expect(channelErrorKey({ code: 'channel_exists', status: 409 })).toBe('threads.dialog.exists');
    expect(channelErrorKey({ code: 'owner_page_only', status: 403 })).toBe('threads.dialog.ownerOnly');
    expect(channelErrorKey(new Error('boom'))).toBe('threads.dialog.failed');
    const dialog = src('components/threads/ChannelDialog.tsx');
    expect(dialog).toMatch(/data-testid="threads-create-error"/);
    expect(dialog).toMatch(/op: 'create'/);
    expect(dialog).toMatch(/'rename'/);
    expect(dialog).toMatch(/'purpose'/);
    expect(dialog).toMatch(/channel\.archived \? 'unarchive' : 'archive'/);
    expect(dialog).not.toMatch(/'delete'/);
  });
  it('the empty column says how to open one; nothing is seeded', () => {
    const en = src('context/I18nContext.tsx');
    expect(en).toContain('"threads.column.empty": "Open channels like Design or Engineering; agents post into the one that fits"');
    expect(src('components/threads/ChannelList.tsx')).toMatch(/active\.length === 0 &&/);
  });
});

describe('the phone (criterion 16)', () => {
  it('telefon A: no channel screen; thread → feed → out', () => {
    expect(phoneBack('thread')).toBe('feed');
    expect(phoneBack('feed')).toBeNull();
  });
  it('telefon A: the channels are chips on the feed (All first, open channels, their counts)', () => {
    const summary = {
      count: 3, priority: true,
      channels: [
        { id: 'eng', name: 'Engineering', purpose: '', archived: false, unread: 0 },
        { id: 'gro', name: 'growth', purpose: '', archived: false, unread: 2 },
        { id: 'old', name: 'old', purpose: '', archived: true, unread: 1 },
      ],
    };
    expect(phoneChannelChips(summary, 'All')).toEqual([
      { key: 'all', label: 'All', count: 3 },
      { key: 'eng', label: 'engineering' },
      { key: 'gro', label: 'growth', count: 2 },
    ]);
    expect(phoneChannelChips(undefined, 'All')).toEqual([{ key: 'all', label: 'All' }]);
    const win = src('components/threads/ThreadsInstance.tsx');
    expect(win).toMatch(/<PhoneStrip items=\{phoneChannelChips\(summary, t\('threads\.all'\)\)\}/);
    expect(win).toMatch(/<PhoneNavHeader/);
    expect(win).not.toMatch(/step === 'channels'/);
  });
  it('every needs-yes an agent wrote that he has not answered waits, newest first; Yes / No are a reply', () => {
    const base = post({ ref: 'a', at: '2026-12-07T10:00:00Z' });
    const yes = (o: Record<string, unknown>) => ({ ...base, postKind: 'needs-yes' as const, ...o });
    const refs = (...a: Parameters<typeof openQuestions>) => openQuestions(...a).map((p) => p.ref);
    expect(refs([base])).toEqual([]);
    const older = yes({ ref: 'y1', at: '2026-12-07T09:00:00Z' });
    const newer = yes({ ref: 'y2', at: '2026-12-07T11:00:00Z' });
    expect(refs([older, newer])).toEqual(['y2', 'y1']);
    expect(refs([newer, older], questionStates([newer, older], new Set(['y2'])))).toEqual(['y1']);
    expect(refs([yes({ said: [{ kind: 'owner', at: '2026-12-07T12:00:00Z' }] })])).toEqual([]);
    expect(refs([yes({ said: [{ kind: 'agent', at: '2026-12-07T12:00:00Z' }] })])).toEqual(['a']);
    expect(refs([yes({ channelArchived: true })])).toEqual([]);
    expect(refs([yes({ author: { kind: 'owner', slug: 'me', name: 'Me' } })])).toEqual([]);
    // Both chips go the way his typed answer goes (the outbox keeps one that did not go, with its
    // reason), and only what the server took closes the question.
    const box = src('components/threads/ThreadSendBox.tsx');
    expect(box).toMatch(/onClick=\{\(\) => answer\(word\)\}/);
    expect(box).toMatch(/send\(word, true\);/);
    expect(box).toMatch(/sendLanded\(m\.id\); if \(r\.ref\) onSentRef\.current\?\.\(r\.ref\); if \('ref' in m\.place\) live\.current\.onAnswered\?\.\(m\.place\.ref\);/);
    // Never on the Mac, whose Threads look stays as it was.
    expect(src('components/threads/ThreadsInstance.tsx')).toMatch(/ask=\{phone && openPost && stillAsks\(openPost, questions\) \? openPost : null\}/);
  });
  it('two questions of one routine agent: his answer to the newer closes both, everywhere (owner 23 Dec)', () => {
    const doc = (slug: string) => ({ kind: 'run' as const, slug, name: 'Doc', agent: 'doc' });
    const ask = (o: Record<string, unknown>) => ({ ...post({}), source: 'run' as const, postKind: 'needs-yes' as const, said: [], replies: [], ...o }) as FeedPost;
    const no = [{ kind: 'owner' as const, at: '2026-12-23T20:19:36Z', text: 'No' }];
    const morning = ask({ ref: 'morning', author: doc('doc-morning'), at: '2026-12-20T08:12:00Z' });
    const night = ask({ ref: 'night', author: doc('doc-night'), at: '2026-12-22T22:50:00Z', said: no });
    const states = questionStates([night, morning]);
    expect(Object.fromEntries(states)).toEqual({ night: 'answered', morning: 'passed' });
    expect(openQuestions([night, morning])).toEqual([]);
    expect(threadsByAgent([night, morning]).rows.map((r) => r.asking)).toEqual([false]);
    // The mark on each post says how it closed; neither vanishes.
    const say = (k: string) => k;
    expect(kindLabel('needs-yes', say, states.get('night'))).toBe('threads.question.answered');
    expect(kindLabel('needs-yes', say, states.get('morning'))).toBe('threads.question.passed');
    // Closed the moment the answer is sent, before the feed brings it back.
    const unsaid = { ...night, said: [] } as FeedPost;
    expect(openQuestions([unsaid, morning], questionStates([unsaid, morning], new Set(['night'])))).toEqual([]);

    // Truly separate questions stay open: a newer one he has not answered, an answer to the OLDER
    // one, another agent's, the same agent in another project, and posts written from a session.
    expect(openQuestions([unsaid, morning])[0]?.ref).toBe('night');
    expect(openQuestions([unsaid, { ...morning, said: no } as FeedPost])[0]?.ref).toBe('night');
    expect(openQuestions([night, { ...morning, author: { ...doc('x'), agent: 'muse' } } as FeedPost])[0]?.ref).toBe('morning');
    expect(openQuestions([night, { ...morning, project: 'elsewhere' } as FeedPost])[0]?.ref).toBe('morning');
    const sup = { kind: 'super' as const, slug: '_super', name: 'Super Agent' };
    expect(openQuestions([{ ...night, source: 'post', author: sup } as FeedPost, { ...morning, source: 'post', author: sup } as FeedPost])[0]?.ref).toBe('morning');
  });
  it('the phone home has a Threads tab in its bar (owner 8 Dec), and the window mounts on the phone', () => {
    expect(src('components/phone/PhoneHome.tsx')).not.toMatch(/pg-threads-entry/);
    expect(src('components/phone/PhoneHome.tsx')).toMatch(/<PhoneTabBar \{\.\.\.bar\} threads=\{\{ label: t\('threads\.row'\)/);
    expect(src('components/phone/glass/PhoneTabBar.tsx')).toMatch(/item\('threads', 'bell'/);
    expect(src('components/layout/WindowChrome.tsx')).toMatch(/onThreads=\{openThreads\}\n\s+onThreadsAt=\{openThreadsAt\}/);
    expect(src('components/layout/WindowChrome.tsx')).toMatch(/phone=\{glass\}/);
  });

  it('on a phone Threads is a page of the home: the bar stays (owner 12 Dec, Slack\'s way)', () => {
    const chrome = src('components/layout/WindowChrome.tsx');
    // Only the phone's floating home: an upright tablet keeps the Threads window as its door.
    expect(chrome).toMatch(/floatingHomeRef\.current = glass && phoneLayout === 'phone';/);
    // Every open (the tab, a notice, a widget) brings the home forward and asks it for the tab.
    expect(chrome).toMatch(/if \(floatingHomeRef\.current\) \{\n\s+setFloatingOpen\(true\);\n\s+setThreadsAsk\(\(n\) => n \+ 1\);\n\s+return;/);
    // The window is the home's Threads page there, never the overlay over a chat.
    expect(chrome).toMatch(/<ThreadsInstance tab shown=\{homeShown && threadsTabOn\}/);
    expect(chrome).toMatch(/threadsNonce > 0 && !\(glass && phoneLayout === 'phone'\) && <Part of="threads" render=\{\(\{ ThreadsInstance \}\) => <ThreadsInstance shown=\{threadsShown\}/);
    const win = src('components/threads/ThreadsInstance.tsx');
    // No back on the tab's feed: the bar is the way out.
    expect(win).toMatch(/back=\{tab \? null : \{ count: 0, onBack: back \}\}/);
    // A place comes in over the home, a thread over the place (each kept mounted under the next);
    // the edge drag pulls back the one under it.
    expect(win).toMatch(/usePhoneEdgeBack\(\{ enabled: home && shown && !homeFront && !underIsPlace, hostRef: homeLayerRef, onBack: back \}\)/);
    expect(win).toMatch(/usePhoneEdgeBack\(\{ enabled: home && shown && underIsPlace, hostRef: placeLayerRef, onBack: back \}\)/);
  });

  it("on a phone tab Threads is Slack's phone app: a home, places over it, a thread over them (threads-telefon-slack)", () => {
    const win = src('components/threads/ThreadsInstance.tsx');
    expect(win).toMatch(/const home = phone && tab;/);
    // Every place is a slice of the whole feed: All, no filter, no request of its own.
    expect(win).toMatch(/useThreadsFeed\(home \? 'all' : sel, home \? EMPTY_FILTERS : effective\)/);
    expect(win).toMatch(/placePosts\(posts, at, kept\.current\.refs\)/);
    // Leaving a place ends its visit: Unreads never opens on what an earlier visit showed (C2).
    expect(win).toMatch(/if \(!at \|\| at\.kind === 'agent'\) \{ kept\.current = \{ visit: '', refs: new Set\(\) \}; return \[\]; \}/);
    // The bar steps away in a thread only (C4).
    expect(win).toMatch(/const inside = tab && phone && step === 'thread';/);
    // A widget's Unreads opens the Unreads place; every other press of the tab, the home.
    expect(win).toMatch(/setPlace\(home && target\?\.kind === 'unread' \? \{ kind: 'unreads' \} : null\);/);
    // The focus is given inside the gesture, to the thread's OWN box (C8).
    expect(win).toMatch(/const openToReply = \(ref: string\) => flushSync\(/);
    const panel = src('components/threads/ThreadPanel.tsx');
    expect(panel).toMatch(/if \(focusBox\) panelRef\.current\?\.querySelector/);
    // The seed draws the post; only what the server returned is marked read.
    expect(panel).toMatch(/const post = detail\?\.post \?\? seed;/);
    expect(panel).toMatch(/const lastId = detail\?\.post\.lastId \?\? '';/);
    const chat = src('components/threads/PhoneThreadsChat.tsx');
    // Seen = read, the feed's own rule, only while the conversation is in front.
    expect(chat).toMatch(/useSeenPosts\(scrollRef, watching \? unreadSignature\(row\.posts\) : '', onSeen\)/);
    // The reply goes under the newest post through the thread's own box; the chat button opens the agent's chat.
    expect(chat).toMatch(/<ThreadSendBox place=\{\{ ref: target\.ref \}\}/);
    expect(chat).toMatch(/window\.location\.hash = chatHash\(row\.vault, row\.kind === 'super' \? null : row\.slug\)/);
  });
  it('a Threads row has the finger gestures only where the caller gives it actions (the phone tab)', () => {
    const row = src('components/threads/ThreadMessage.tsx');
    expect(row).toMatch(/usePhoneMessageGestures\(\{ enabled: !!actions, onReply: actions\?\.onReply, ownFocus: true \}\)/);
    expect(row).toMatch(/\{actions && <SwipeReplyMark \/>\}/);
    expect(src('components/threads/ThreadPanel.tsx')).not.toMatch(/actions=/);
  });
  it('the two-line cut is the tablet window\'s; the phone tab draws posts in full (D6)', () => {
    const css = src('components/threads/threads.css');
    for (const l of css.split('\n').filter((x) => /2lh|-webkit-line-clamp: 2/.test(x) && /markdown-body/.test(x))) expect(l).toContain('[data-phone]:not([data-tab])');
    expect(css).not.toMatch(/th-plist|th-pcard|th-pbubble/);
  });
});

describe('both themes from tokens (criterion 16)', () => {
  it('threads.css writes no colour of its own', () => {
    const css = src('components/threads/threads.css');
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(css).not.toMatch(/\brgba?\(/);
    expect(css).not.toMatch(/\bhsla?\(/);
  });
  it('every string the window shows has an English and a Turkish copy', () => {
    const i18n = src('context/I18nContext.tsx');
    const keys = [...i18n.matchAll(/"(threads\.[^"]+)":/g)].map((m) => m[1]);
    const counts = new Map<string, number>();
    for (const k of keys) counts.set(k, (counts.get(k) ?? 0) + 1);
    expect(counts.size).toBeGreaterThan(50);
    for (const [k, n] of counts) expect(n, k).toBe(2);
  });
  it('no em dash in the owner-facing copy', () => {
    const i18n = src('context/I18nContext.tsx');
    for (const m of i18n.matchAll(/"(threads\.[^"]+)": "([^"]*)"/g)) expect(m[2], m[1]).not.toContain('—');
  });
});

describe('wave check additions', () => {
  it('the title bar keeps the project and its tabs while the window is in front, none of them lit', () => {
    const bar = src('components/layout/newshell/TitleBar.tsx');
    expect(bar).not.toMatch(/threadsShown|ns-threads-title|ThreadsBell/);
    // The project under Threads still draws its controls, and only that one.
    const controls = src('components/layout/newshell/NewShellControls.tsx');
    expect(controls).toMatch(/const under = !isActive && threadsShown && !!vault && vault === activeVault;/);
    expect(controls).toMatch(/if \(!isActive && !under\) return null;/);
    for (const el of ['PageTabs', 'Rail']) expect(controls, el).toMatch(new RegExp(`<${el} [^\\n]*onNavigate=\\{openPage\\} onChat=\\{openChat\\}[^\\n]*unlit=\\{under\\}`));
    // A press leaves Threads first: a window move, remembered by the arrows.
    expect(controls).toMatch(/const openPage = [^\n]*if \(under && vault\) goToPlace\(\{ vault, kind: 'page', page,/);
    expect(controls).toMatch(/const openChat = [^\n]*if \(under && vault\) goToPlace\(\{ vault, kind: 'chat' \}\)/);
    expect(src('components/layout/newshell/PageTabs.tsx')).toMatch(/const lit = unlit \? null : litTab\(/);
  });

  it('Retry on a failed project goes through the hook, not the component', () => {
    expect(src('hooks/useThreads.ts')).toMatch(/export function useRetryThreadsFeed\(\)/);
    expect(src('components/threads/ThreadsInstance.tsx')).toMatch(/onRetry=\{retryFeed\}/);
  });

  it('a channel says when he opened it, in the intro and the details', () => {
    expect(openedOn(undefined)).toBeNull();
    expect(openedOn('not a date')).toBeNull();
    expect(openedOn(local(2026, 12, 3, 9), 'en-GB')).toBe('3 December');
    expect(src('components/threads/ChannelHeader.tsx')).toMatch(/t\('threads\.intro\.opened'\)\.replace\('\{date\}', date\)/);
    expect(src('components/threads/ChannelDialog.tsx')).toMatch(/t\('threads\.dialog\.createdOn'\)\.replace\('\{date\}', opened\)/);
    expect(src('context/I18nContext.tsx')).toContain('"threads.intro.opened": "You opened this channel on {date}."');
  });

  it('a posted mention token is drawn as its chip; code and unknown tokens stay as written', () => {
    const rows = mentionRows([
      { target: 'super:Lighthouse', kind: 'super', name: 'Super Agent', project: 'Lighthouse', group: 'super', available: true },
      { target: 'global:quill', kind: 'global', name: 'Quill', project: 'Orchard', group: 'global', available: true },
    ], t);
    expect(withMentionChips('Nice. @SuperAgent-Lighthouse run it, @Quill.', rows))
      .toBe('Nice. <span class="th-mention">@Super Agent · Lighthouse</span> run it, <span class="th-mention">@Quill</span>.');
    expect(withMentionChips('`@Quill` and @Nobody', rows)).toBe('`@Quill` and @Nobody');
    expect(withMentionChips('@Quill', [])).toBe('@Quill');
    // The feed has no targets list: a Super's token still draws as its chip there.
    expect(withMentionChips('ask @SuperAgent-Orchard', [])).toBe('ask <span class="th-mention">@Super Agent · Orchard</span>');
    // A chip's words are text, never markup, and a tag in the body never rides in beside it.
    expect(threadsBody('@Quill <b>hi</b>', rows)).toBe('<span class="th-mention">@Quill</span> &lt;b>hi&lt;/b>');
    const evil = mentionRows([{ target: 'global:x', kind: 'global', name: 'x<img src=y>', project: 'Orchard', group: 'global', available: true }], t);
    const drawn = threadsBody(`@${evil[0].token} hi`, evil);
    expect(drawn).not.toMatch(/<img/);
    const panel = src('components/threads/ThreadPanel.tsx');
    expect(panel).toMatch(/mentions=\{mentions\.rows\}/);
  });

  it('after Create the new channel is in the cache before it is selected, and only a channel that went away falls back', () => {
    const before = { count: 0, priority: false, channels: [{ id: 'design', name: 'Design', purpose: '', archived: false, unread: 0 }] };
    const after = withCreatedChannel(before, { id: 'launch', name: 'Launch', purpose: 'Go-live', createdAt: '2026-12-06T09:00:00.000Z' });
    expect(after.channels.map((c) => c.id)).toEqual(['design', 'launch']);
    expect(withCreatedChannel(undefined, { id: 'launch', name: 'Launch', purpose: '' }).channels).toHaveLength(1);
    const seen = new Set(['design']);
    expect(selectionGone('launch', before.channels, seen)).toBe(false); // never seen: not "gone"
    expect(selectionGone('design', [], seen)).toBe(true);
    expect(selectionGone('all', [], seen)).toBe(false);
    expect(src('hooks/useThreads.ts')).toMatch(/qc\.setQueryData<UnreadSummary>\(keys\.unread, \(s\) => withCreatedChannel\(s, res\.channel\)\);\n\s+\}\n\s+invalidate\(\);/);
    expect(src('components/threads/ThreadsInstance.tsx')).toMatch(/selectionGone\(sel, summary\.channels, seenRef\.current\)/);
  });

  it('postsToday counts the channel\'s whole feed, whatever the Unread toggle shows', () => {
    expect(src('components/threads/ThreadsInstance.tsx')).toMatch(/const countQ = useThreadsFeed\(sel, EMPTY_FILTERS,/);
  });

  it('a count says Priority in words too, never by colour alone', () => {
    const tt = (k: string) => ({ 'threads.aria.unread': '{n} unread', 'threads.aria.priority': 'a Priority post among them' } as Record<string, string>)[k] ?? k;
    expect(threadsCountLabel('Threads', { count: null, hot: false }, tt)).toBe('Threads');
    expect(threadsCountLabel('Threads', { count: 4, hot: false }, tt)).toBe('Threads, 4 unread');
    expect(threadsCountLabel('Threads', { count: 4, hot: true }, tt)).toBe('Threads, 4 unread, a Priority post among them');
    expect(src('components/layout/newshell/ThreadsRow.tsx')).toMatch(/aria-label=\{threadsCountLabel\(label, state, t\)\}/);
    // The phone's Threads tab (owner 8 Dec: in the tab bar) carries the same words as its label.
    expect(src('components/phone/PhoneHome.tsx')).toMatch(/aria: threadsCountLabel\(t\('threads\.row'\), state, t\)/);
    expect(src('components/phone/glass/PhoneTabBar.tsx')).toMatch(/'aria-label': aria/);
  });

  it('threads.css sizes type and corners from the tokens, so zoom moves it (3-4 sizes)', () => {
    const css = src('components/threads/threads.css');
    expect(css).not.toMatch(/font-size:\s*[0-9.]+(px|rem|em)/);
    expect(css).not.toMatch(/border-radius:\s*[0-9.]+(px|%)/);
    const sizes = new Set([...css.matchAll(/font-size: var\((--font-size-[a-z0-9]+)\)/g)].map((m) => m[1]));
    expect(sizes.size).toBeGreaterThanOrEqual(3);
    expect(sizes.size).toBeLessThanOrEqual(4);
    expect(sizes.has('--font-size-2xs')).toBe(false); // the AGENT tag stays at or above 11px
    expect(css).toMatch(/\.th-new span \{[^}]*color: var\(--color-error-ink\)/);
    // Initials sit on a tint darkened toward onyx (white text at 4.5:1 or better, both themes).
    expect(css).toMatch(/\.th-tint-7 \{ background: var\(--agent-tint-7\); \}/);
  });

  it('Manage members with Threads in front waits for the project, like the Global window', () => {
    expect(src('components/layout/WindowChrome.tsx')).toMatch(/const fromGlobal = globalShownRef\.current \|\| threadsShownRef\.current;/);
  });

  it('the details dialog takes focus on open (About has no field) and gives it back on close', () => {
    const dialog = src('components/threads/ChannelDialog.tsx');
    expect(dialog).toMatch(/\?\? box;\n\s+first\?\.focus\(\);\n\s+return \(\) => \{ if \(opener\?\.isConnected\) opener\.focus\(\); \};/);
  });
  it('the header and the filter row never clip, so the From and Project menus open below the bar', () => {
    const css = src('components/threads/threads.css');
    const rule = (sel: string) => css.match(new RegExp(`\\.threads-window ${sel} \\{[^}]*\\}`))?.[0] ?? '';
    expect(rule('\\.th-head')).toMatch(/display: flex/);
    expect(rule('\\.th-head')).not.toMatch(/overflow/);
    expect(rule('\\.th-filters')).not.toMatch(/overflow/);
  });
});
