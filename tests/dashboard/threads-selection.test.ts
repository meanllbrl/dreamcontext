/** Comment / Copy on selected words in Threads (owner 2026-12-24). */
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { boxReadyForQuotes, quoteIntoThread, threadBoxId, threadQuoteAttachment, withoutQuotes } from '../../dashboard/src/components/threads/threadQuote.js';
import { bindIntent, intentFor, mentionRows, sayMentions } from '../../dashboard/src/components/threads/threadsModel.js';
import { insertTokenAt, refToken } from '../../dashboard/src/components/sleepy/chat/composerRefs.js';
import { composeOutgoing, readScratch } from '../../dashboard/src/components/sleepy/chat/composerScratch.js';

const src = (rel: string) => readFileSync(join(__dirname, '../../dashboard/src', rel), 'utf8');

describe('selected words in Threads', () => {
  it('the feed and the thread panel are places a selection counts, each row named, the box outside', () => {
    const feed = src('components/threads/ThreadsFeed.tsx');
    const panel = src('components/threads/ThreadPanel.tsx');
    for (const s of [feed, panel]) {
      expect(s).toContain('<SelectionScope handler={selection}>');
      expect(s).toMatch(/itemId=/);
    }
    expect(feed.indexOf('</SelectionScope>')).toBeLessThan(feed.indexOf('{composer !== undefined'));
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

  it('a quote sent as FYI goes as FYI, with words or alone', () => {
    const att = threadQuoteAttachment('Super Agent', '11:53', 'the cover is wrong')!;
    const quoted = insertTokenAt('', 0, refToken(att)).draft;
    const draft = `${quoted}good to know`;
    const text = composeOutgoing(draft, [att], null, (p) => p, {}).message;
    expect(text).toContain('> Super Agent, 11:53');
    expect(text).not.toContain(draft);
    expect(intentFor(text, bindIntent('fyi', draft, 1), 2)).toBe('fyi');
    expect(intentFor('something else', bindIntent('fyi', draft, 1), 2)).toBe('job');
    // With nothing to send yet, the press binds nothing: his next Enter is a job again.
    expect(src('components/threads/ThreadSendBox.tsx')).toMatch(/if \(!disc\?\.classList\.contains\('is-enabled'\)\) \{ pendingRef\.current = null; return; \}\n\s+pendingRef\.current = bindIntent/);
    expect(intentFor(composeOutgoing(quoted, [att], null, (p) => p, {}).message, bindIntent('fyi', quoted, 1), 2)).toBe('fyi');
  });

  it('waits for the box to take its kept draft back before it goes in', () => {
    vi.useFakeTimers();
    try {
      const box = threadBoxId('orchard:_super:kept');
      quoteIntoThread('orchard:_super:kept', 'Super Agent', '11:53', 'the cover is wrong');
      expect(readScratch(box).attachments).toHaveLength(0);
      const leave = boxReadyForQuotes(box);
      expect(readScratch(box).attachments).toHaveLength(1);
      quoteIntoThread('orchard:_super:kept', 'Super Agent', '11:54', 'the line is cut');
      expect(readScratch(box).attachments).toHaveLength(2);
      leave();
    } finally { vi.clearAllTimers(); vi.useRealTimers(); }
    expect(src('components/threads/ThreadSendBox.tsx')).toContain('boxVault == null ? undefined : boxReadyForQuotes(scratchId)');
  });

  it('on the phone it goes to the open thread, never to the conversation box under it', () => {
    vi.useFakeTimers();
    try {
      const ref = 'orchard:_super:both';
      const chat = 'threads-dm:super';
      const leaveChat = boxReadyForQuotes(chat);
      const leaveThread = boxReadyForQuotes(threadBoxId(ref));
      quoteIntoThread(ref, 'Super Agent', '11:53', 'the cover is wrong');
      expect(readScratch(threadBoxId(ref)).attachments).toHaveLength(1);
      expect(readScratch(chat).attachments).toHaveLength(0);
      leaveChat(); leaveThread();
    } finally { vi.clearAllTimers(); vi.useRealTimers(); }
    // The two boxes never share a bucket: a chip staged for one is never taken by the other.
    expect(src('components/threads/PhoneThreadsChat.tsx')).toContain('const bucket = `threads-dm:${row.id}`');
  });

  it('a name inside the quote names no one; one he types does', () => {
    const rows = mentionRows([{ target: 'global:quill', kind: 'global', name: 'Quill', project: 'Orchard', group: 'global', available: true }], (k) => k);
    const said = '> Super Agent, 11:53: “ask @Harbor or @Quill”\n\n';
    expect(sayMentions(withoutQuotes(`${said}fine`), rows, 'job')).toEqual({ mentions: [], refused: null });
    expect(sayMentions(withoutQuotes(`${said}@Quill do it`), rows, 'job').mentions).toEqual([{ target: 'global:quill', intent: 'job' }]);
  });
});

describe('a send answered after its box closed', () => {
  it('moves no feed: the box lets go of onSent as it unmounts', () => {
    expect(src('components/threads/ThreadSendBox.tsx')).toContain('return () => { onSentRef.current = undefined; };');
  });
});
