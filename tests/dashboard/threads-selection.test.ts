/** Comment / Copy on selected words in Threads (owner 2026-12-24). */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { threadBoxId, threadQuoteAttachment, withoutQuotes } from '../../dashboard/src/components/threads/threadQuote.js';
import { mentionRows, sayMentions } from '../../dashboard/src/components/threads/threadsModel.js';

const src = (rel: string) => readFileSync(join(__dirname, '../../dashboard/src', rel), 'utf8');

describe('selected words in Threads', () => {
  it('the feed and the thread panel are places a selection counts, each row named, the box outside', () => {
    const feed = src('components/threads/ThreadsFeed.tsx');
    const panel = src('components/threads/ThreadPanel.tsx');
    for (const s of [feed, panel]) {
      expect(s).toContain('<SelectionScope handler={selection}>');
      expect(s).toMatch(/itemId=/);
    }
    expect(feed.indexOf('</SelectionScope>')).toBeLessThan(feed.indexOf('{composer ??'));
    expect(panel.indexOf('</SelectionScope>')).toBeLessThan(panel.indexOf('<ThreadSendBox'));
    // A post he read stays on screen in Unreads only: its words can be commented on too.
    expect(feed).toContain('const post = shown.find((p) => p.ref === id);');
    const row = src('components/threads/ThreadMessage.tsx');
    expect(row).toContain('data-item-id={itemId}');
    // A press that only drops a selection never opens the thread.
    expect(row).toContain('if (selectedAtPress.current || hasSelection())');
  });

  it('Comment quotes whose message and when, on one line', () => {
    const att = threadQuoteAttachment('Super Agent', '11:53', 'Onboarding is weak:\nour own design call.');
    expect(att?.text).toBe('> Super Agent, 11:53: “Onboarding is weak: our own design call.”');
    expect(threadQuoteAttachment('Super Agent', '11:53', '  \n ')).toBeNull();
  });

  it('goes in that thread\'s own box (the feed opens the thread first)', () => {
    expect(threadBoxId('orchard:_super:x')).toBe('threads:orchard:_super:x');
    expect(src('components/threads/ThreadPanel.tsx')).toContain('scratchId={`threads:${threadRef}`}');
    expect(src('components/threads/ThreadsInstance.tsx')).toContain('open(ref); quoteIntoThread(ref, who, at, selected);');
  });

  it('a name inside the quote names no one; one he types does', () => {
    const rows = mentionRows([{ target: 'global:quill', kind: 'global', name: 'Quill', project: 'Orchard', group: 'global', available: true }], (k) => k);
    const said = '> Super Agent, 11:53: “ask @Harbor or @Quill”\n\n';
    expect(sayMentions(withoutQuotes(`${said}fine`), rows, 'job')).toEqual({ mentions: [], refused: null });
    expect(sayMentions(withoutQuotes(`${said}@Quill do it`), rows, 'job').mentions).toEqual([{ target: 'global:quill', intent: 'job' }]);
  });
});
