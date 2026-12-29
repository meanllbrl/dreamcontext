/**
 * Threads rows: a chat card in a post reads as words (never its raw JSON), his own lines carry his
 * name when it is known, his words that went to no hand-off say where they went, and every face is
 * the app's own avatar. Fictional projects and agents only ("Orchard", "Quill").
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { threadsParts } from '../../dashboard/src/components/threads/threadsBody.js';
import { BROKEN_CARD_LINE } from '../../src/lib/threads/post-blocks.js';
import {
  ownerAuthor, ownerWentLine, ownerWentState, rowAuthor, threadsLines, type FeedPost, type ThreadDetail,
} from '../../dashboard/src/components/threads/threadsModel.js';

const here = fileURLToPath(new URL('.', import.meta.url));
const src = (rel: string) => readFileSync(join(here, '../../dashboard/src', rel), 'utf8');
const t = (k: string) => ({
  'threads.you': 'You',
  'threads.went.run': 'Went to {name}: it picks this run back up and answers here',
  'threads.went.runAnswered': 'Went to {name}, who picked this run back up',
  'threads.went.runWaits': 'Went to {name}: it waits for the answer being written now',
  'threads.went.nowhere': 'This reached no one. Type @ to hand it to someone.',
  'threads.went.away': 'Handed to a project not on this phone. Its answer is in that project.',
} as Record<string, string>)[k] ?? k;

function post(over: Partial<FeedPost> = {}): FeedPost {
  return {
    ref: 'Orchard:night-digest:2026-12-06T10:00:00.000Z', project: 'Orchard',
    author: { kind: 'run', slug: 'night-digest', name: 'Quill' }, source: 'run', title: 'Digest', body: 'b',
    priority: 'normal', postKind: null, channel: null, channelArchived: false, at: '2026-12-06T10:00:00.000Z',
    unread: false, replies: [], handed: [], last: '2026-12-06T10:00:00.000Z', lastId: 'a', ...over,
  };
}

/** The words a post without a drawing becomes: one run of markdown, or nothing. */
const words = (md: string): string => threadsParts(md).map((p) => (p.kind === 'md' ? p.text : '[drawing]')).join('\n---\n');

describe('a chat card in a post reads as words', () => {
  const card = '```dream-view\n{"type":"run","id":"apply","command":"nvm alias default 22 && node -v","why":"Make 22 the default"}\n```';

  it('a run card becomes its reason and its command as code, never the JSON', () => {
    const out = words(`Fix below.\n\n${card}\n\nThen reopen.`);
    expect(out).not.toContain('"type"');
    expect(out).toContain('Make 22 the default');
    expect(out).toContain('```sh\nnvm alias default 22 && node -v\n```');
    expect(out).toContain('Then reopen.');
  });

  it('buttons are their labels, a tab title says nothing, a checklist keeps its items', () => {
    expect(words('a\n\n```dream-actions\n[{"label":"Open","action":"task","id":"x"}]\n```\n')).toBe('a\n\n- Open: task `x`');
    expect(words('```dream-view\n{"type":"title","text":"Hi"}\n```\nb')).toBe('b');
    expect(words('```dream-view\n{"type":"checklist","title":"Key","items":[{"id":"1","text":"Open Users"}]}\n```'))
      .toBe('**Key**\n\n- [ ] Open Users');
  });

  it('a card nobody can read says so, never its JSON; any other code stays as written', () => {
    expect(words('```dream-view\n{nope\n```')).toBe(BROKEN_CARD_LINE);
    expect(words('```json\n{"type":"run"}\n```')).toBe('```json\n{"type":"run"}\n```');
  });

  it('the words a card becomes are still data: a tag in its reason is shown as text', () => {
    const out = words('```dream-view\n{"type":"run","command":"ls","why":"<img src=x onerror=alert(1)>"}\n```');
    expect(out).not.toMatch(/(?<!\\)<img/);
    expect(out).toContain('\\<img');
  });

  it('a command holding a fence gets a longer fence', () => {
    const out = words('```dream-view\n{"type":"run","command":"echo ```"}\n```');
    expect(out).toContain('````sh\necho ```\n````');
  });
});

describe('his own lines', () => {
  it('carry his name when the server knows it, else "You"', () => {
    expect(ownerAuthor(post({ ownerName: 'Ada Vale' }), t)).toMatchObject({ name: 'Ada Vale', owner: true, initials: 'AV' });
    expect(ownerAuthor(post(), t)).toMatchObject({ name: 'You', owner: true });
  });

  const detail = (source: 'run' | 'post', withAnswer: boolean, handoffs?: { id: string; target: string; intent: 'job' }[]): ThreadDetail => ({
    post: post({ source }),
    entries: [
      { id: '1', runId: 'r', kind: 'agent', at: '2026-12-06T10:00:00.000Z', text: 'post', via: 'cli' },
      { id: '2', runId: 'r', kind: 'user', at: '2026-12-06T10:05:00.000Z', text: 'how many signed up?', via: 'dashboard', ...(handoffs ? { handoffs } : {}) },
      ...(withAnswer ? [{ id: '3', runId: 'r', kind: 'agent' as const, at: '2026-12-06T10:09:00.000Z', text: '12', via: 'cli' }] : []),
    ],
    replies: [], handed: [],
  });

  it('a plain reply under a run post says the run took it, and that it answered', () => {
    const waiting = threadsLines(detail('run', false)).find((l) => l.kind === 'owner');
    expect(waiting).toMatchObject({ went: { to: 'run', answered: false } });
    expect(ownerWentLine({ to: 'run', answered: false }, 'Quill', t)).toBe('Went to Quill: it picks this run back up and answers here');
    const answered = threadsLines(detail('run', true)).find((l) => l.kind === 'owner');
    expect(answered).toMatchObject({ went: { to: 'run', answered: true } });
    expect(ownerWentLine({ to: 'run', answered: false, waits: true }, 'Quill', t)).toBe('Went to Quill: it waits for the answer being written now');
  });

  it('words with a hand-off carry no extra line; words that reached no one say so', () => {
    const handed = threadsLines(detail('post', false, [{ id: 'h', target: 'member:Orchard/quill', intent: 'job' }])).find((l) => l.kind === 'owner');
    expect(handed && 'went' in handed ? handed.went : undefined).toBeUndefined();
    const lost = threadsLines(detail('post', false)).find((l) => l.kind === 'owner');
    expect(lost).toMatchObject({ went: { to: 'nowhere' } });
    expect(ownerWentLine({ to: 'nowhere' }, 'Quill', t)).toContain('Type @');
    expect(ownerWentState({ to: 'nowhere' })).toBe('refused');
  });

  it('on a phone, words handed to a project not on it read as handed there, never red', () => {
    const d = detail('post', false, []);
    d.entries[1] = { ...d.entries[1], handedAway: 1 };
    const away = threadsLines(d).find((l) => l.kind === 'owner');
    expect(away).toMatchObject({ went: { to: 'away' } });
    expect(ownerWentLine({ to: 'away' }, 'Quill', t)).toBe('Handed to a project not on this phone. Its answer is in that project.');
    expect(ownerWentState({ to: 'away' })).toBe('queued');
    expect(ownerWentState({ to: 'run', answered: true })).toBe('answered');
  });

  it('the feed line under his channel message: all hand-offs hidden reads as handed away, not red', () => {
    const feed = src('components/threads/ThreadsFeed.tsx');
    expect(feed).toMatch(/away \? 'queued' : 'refused'/);
    // A refused hidden hand-off reached no one: it stays red.
    expect(feed).toMatch(/isHidden\(h\) && !h\.failed/);
    expect(feed).toMatch(/away \? 'threads\.went\.away' : 'threads\.went\.nowhere'/);
  });

  it('the panel draws the line under his words and his name, not a fixed "You"', () => {
    const panel = src('components/threads/ThreadPanel.tsx');
    expect(panel).toContain('threads-owner-went');
    expect(panel).toContain('author={owner}');
    expect(panel).not.toContain("initials(t('threads.you'))");
  });
});

describe('faces', () => {
  it('a row author keeps the face, photo and logo the server sent, and the project to read them from', () => {
    const a = rowAuthor({ kind: 'member', slug: 'quill', name: 'Quill', face: { shape: 2, color: 3 }, photo: { slug: 'quill', stamp: 7 } }, 'Orchard', t);
    expect(a).toMatchObject({ face: { shape: 2, color: 3 }, photo: { slug: 'quill', stamp: 7 }, project: 'Orchard' });
    expect(rowAuthor({ kind: 'super', slug: '_super', name: 'Super Agent', logo: 9 }, 'Orchard', t)).toMatchObject({ gem: true, logo: 9 });
  });

  it('the row face is the Team page\'s AgentAvatar, not a new avatar', () => {
    const msg = src('components/threads/ThreadMessage.tsx');
    expect(msg).toContain("import { AgentAvatar } from '../agents/AgentAvatar'");
    expect(msg).toContain('<ThreadFace author={author} />');
  });
});
