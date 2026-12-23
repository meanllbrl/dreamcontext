/**
 * Threads phase 1, W2, end review r1: the window's states drawn for real (server render), not
 * pinned on source. The feed's own error line, the channel column's "could not load", a body
 * handed to MarkdownPreview with no raw tag in it on every Threads row, the channel list's button
 * roles, and Priority said in words. Fictional projects, agents and channels only: "Orchard",
 * "Lighthouse", agents "Quill" and "Ledger".
 */
import { describe, it, expect, vi } from 'vitest';
import { createElement } from '../../dashboard/node_modules/react/index.js';
import { renderToStaticMarkup } from '../../dashboard/node_modules/react-dom/server.node.js';
import { marked } from 'marked';

const drawn = vi.hoisted(() => ({ bodies: [] as string[] }));

vi.mock('../../dashboard/src/context/I18nContext.js', () => ({
  useI18n: () => ({ locale: 'en', setLocale: () => {}, t: (key: string) => key }),
  useOptionalI18n: () => null,
  I18nProvider: ({ children }: { children: unknown }) => children,
}));
// A post's files open in BrainFileViewer (dfa0a2685), whose chat cards reach RunCard's
// InlineTerminal and xterm, a browser-only module (`self`). No Threads row draws a terminal:
// stand it in, as the other card render tests do.
vi.mock('../../dashboard/src/components/sleepy/chat/InlineTerminal.js', () => ({ InlineTerminal: () => null }));
// MarkdownPreview writes its HTML in a layout effect (never run by a server render): stand it in
// with one that records exactly what each Threads row hands it.
vi.mock('../../dashboard/src/components/core/MarkdownPreview.js', () => ({
  MarkdownPreview: ({ content }: { content: string }) => {
    drawn.bodies.push(content);
    return null;
  },
}));

const { ThreadsFeed } = await import('../../dashboard/src/components/threads/ThreadsFeed.js');
const { ChannelList } = await import('../../dashboard/src/components/threads/ChannelList.js');
const { ThreadPostMessage } = await import('../../dashboard/src/components/threads/ThreadMessage.js');

type FeedPost = import('../../dashboard/src/components/threads/threadsModel.js').FeedPost;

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

const feed = (extra: Record<string, unknown>) => renderToStaticMarkup(createElement(ThreadsFeed as never, {
  posts: [], channels: [], selectedRef: null, onOpen: () => {}, failed: [], onRetry: () => {}, loading: false, empty: 'EMPTY',
  ...extra,
} as never));

const rawTags = (md: string): string[] => {
  const out: string[] = [];
  const walk = (t: { type: string; raw: string; tokens?: unknown[]; items?: unknown[] }) => {
    if (t.type === 'html') out.push(t.raw);
    for (const k of [...(t.tokens ?? []), ...(t.items ?? [])]) walk(k as never);
  };
  for (const t of marked.lexer(md)) walk(t as never);
  return out;
};

describe('the feed draws every state (error-shown-as-empty)', () => {
  it('a failed feed request shows its own line with Retry, never the empty words', () => {
    const html = feed({ error: true });
    expect(html).toContain('data-testid="threads-feed-error"');
    expect(html).toContain('threads.feed.failed');
    expect(html).toContain('data-testid="threads-feed-error-retry"');
    expect(html).not.toContain('data-testid="threads-feed-empty"');
    expect(html).not.toContain('EMPTY');
  });
  it('a loaded, empty feed says so; one failed project gets its own Retry line', () => {
    expect(feed({})).toContain('data-testid="threads-feed-empty"');
    const html = feed({ failed: ['Lighthouse'], posts: [post()] });
    expect(html).toContain('data-testid="threads-failed-retry"');
    expect(html).not.toContain('data-testid="threads-feed-error"');
  });
});

describe('the channel column draws every state', () => {
  const draw = (extra: Record<string, unknown>) => renderToStaticMarkup(createElement(ChannelList as never, {
    sel: 'all', onSelect: () => {}, onAdd: () => {}, showArchived: true, onToggleArchived: () => {}, ...extra,
  } as never));
  it('a failed unread query says it could not load, with Retry, never "no channels"', () => {
    const html = draw({ summary: undefined, failed: true, onRetry: () => {} });
    expect(html).toContain('data-testid="threads-channels-failed"');
    expect(html).toContain('data-testid="threads-channels-retry"');
    expect(html).not.toContain('threads.column.empty');
  });
  it('still loading says nothing yet; loaded and empty says how to open one', () => {
    expect(draw({ summary: undefined })).not.toContain('threads.column.empty');
    expect(draw({ summary: { count: 0, priority: false, channels: [] } })).toContain('threads.column.empty');
  });
  it('channels are buttons inside list items (no role="listitem" on a button), Priority said in words', () => {
    const html = draw({
      summary: {
        count: 3, priority: true, channels: [
          { id: 'design', name: 'Design', purpose: 'Screens', archived: false, unread: 2 },
          { id: 'old', name: 'Old', purpose: '', archived: true, unread: 0 },
        ],
      },
    });
    expect(html).not.toContain('role="listitem"');
    expect(html).toMatch(/<li><button type="button"[^>]*data-testid="threads-channel-design"/);
    expect(html).toMatch(/<li><button type="button"[^>]*data-testid="threads-channel-old"/);
    expect(html).toMatch(/data-testid="threads-channel-all"[^>]*aria-label="threads\.all, threads\.aria\.unread, threads\.aria\.priority"|aria-label="threads\.all, threads\.aria\.unread, threads\.aria\.priority"[^>]*data-testid="threads-channel-all"/);
  });
});

describe('a post is data (C1) on every Threads row', () => {
  const bypasses = [
    'look ~~~<style>.app{display:none}</style>~~~ here',
    'see \\`<img src=x onerror=1>\\` now',
    '<div style="position:fixed;inset:0"><a href="https://example.test">continue</a></div>',
  ];
  it('the feed hands MarkdownPreview no raw tag', () => {
    drawn.bodies.length = 0;
    feed({ posts: bypasses.map((body, i) => post({ ref: `r${i}`, at: `2026-12-06T10:0${i}:00.000Z`, body })) });
    expect(drawn.bodies).toHaveLength(bypasses.length);
    for (const b of drawn.bodies) expect(rawTags(b), b).toEqual([]);
  });
  it('a reply, an owner line and a run entry are the same row, made safe the same way', () => {
    drawn.bodies.length = 0;
    for (const body of bypasses) {
      renderToStaticMarkup(createElement(ThreadPostMessage as never, {
        author: { name: 'Ledger', tint: 1, initials: 'L', from: 'Lighthouse team' }, at: '10:00', body,
        mentions: [{ token: 'Quill', target: 'global:quill', label: 'Quill', where: '', available: true, kind: 'global', name: 'Quill', display: 'Quill' }],
      } as never));
    }
    expect(drawn.bodies).toHaveLength(bypasses.length);
    for (const b of drawn.bodies) expect(rawTags(b), b).toEqual([]);
  });
  it('a mention in the feed draws as its chip, and the chip is the only HTML', () => {
    drawn.bodies.length = 0;
    feed({ posts: [post({ body: 'Ask @SuperAgent-Lighthouse <b>now</b>' })] });
    expect(drawn.bodies[0]).toBe('Ask <span class="th-mention">@Super Agent · Lighthouse</span> &lt;b>now&lt;/b>');
  });
  it('the AGENT tag is drawn for agents and not for the owner', () => {
    const agent = renderToStaticMarkup(createElement(ThreadPostMessage as never, { author: { name: 'Quill', tint: 0, initials: 'Q' }, at: '10:00', body: '' } as never));
    const owner = renderToStaticMarkup(createElement(ThreadPostMessage as never, { author: { name: 'You', owner: true, tint: 0, initials: 'Y' }, at: '10:00', body: '' } as never));
    expect(agent).toContain('class="th-tag"');
    expect(owner).not.toContain('class="th-tag"');
  });
});
