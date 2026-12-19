/**
 * telefon-sohbetler-1-saniyede-acilir: the phone keeps the chats it saw (any chat, not only the
 * Super's) and the last good avatar picture per identity, so a reload opens them at once.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BUDGET_BYTES, MAX_AGE_MS, isStaleKept, hydratePhoneKeep, phoneKeepStore, resetPhoneKeepForTests } from '../../dashboard/src/lib/phoneKeep';
import { keepChatTranscript, readKeptChatTranscript, keepSuperTranscript, readKeptSuperTranscript } from '../../dashboard/src/components/sleepy/super/superKept';
import { keptPicture, memberPictureKey, superPictureKey } from '../../dashboard/src/components/phone/keptPictures';
import type { HistoryEntry } from '../../dashboard/src/components/sleepy/chatSession';

const entry = (i: number, text = `message ${i}`) => ({ kind: 'text', text, ts: i } as unknown as HistoryEntry);

describe('phone keep store', () => {
  beforeEach(() => resetPhoneKeepForTests());
  afterEach(() => resetPhoneKeepForTests());

  it('reads back what it kept, the newest write winning', () => {
    phoneKeepStore.setItem('a', '1');
    phoneKeepStore.setItem('a', '2');
    expect(phoneKeepStore.getItem('a')).toBe('2');
    expect(phoneKeepStore.getItem('missing')).toBeNull();
  });

  it('never grows past its budget: the oldest write goes first', () => {
    const big = 'x'.repeat(Math.floor(BUDGET_BYTES / 3));
    phoneKeepStore.setItem('old', big);
    phoneKeepStore.setItem('mid', big);
    phoneKeepStore.setItem('new', big);
    phoneKeepStore.setItem('newest', big);
    expect(phoneKeepStore.getItem('old')).toBeNull();
    expect(phoneKeepStore.getItem('newest')).toBe(big);
  });

  it('a kept avatar picture is never trimmed for chat tails, however old', () => {
    phoneKeepStore.setItem('dc.phone.pic.super:A', 'data:image/png;base64,AAAA');
    const big = 'x'.repeat(Math.floor(BUDGET_BYTES / 3));
    for (let i = 0; i < 6; i++) phoneKeepStore.setItem(`chat-${i}`, big);
    expect(phoneKeepStore.getItem('dc.phone.pic.super:A')).toBe('data:image/png;base64,AAAA');
    expect(phoneKeepStore.getItem('chat-0')).toBeNull();
  });

  it('a copy not written for two weeks is stale; a picture never is (W4 age cap)', () => {
    const now = 1_800_000_000_000;
    expect(isStaleKept('chat-transcript:A:c1', now - MAX_AGE_MS - 1, now)).toBe(true);
    expect(isStaleKept('chat-transcript:A:c1', now - MAX_AGE_MS + 1000, now)).toBe(false);
    expect(isStaleKept('dc.phone.pic.super:A', now - 10 * MAX_AGE_MS, now)).toBe(false);
  });

  it('hydrating where there is no IndexedDB (the desktop, a test) settles at once', async () => {
    await expect(hydratePhoneKeep()).resolves.toBeUndefined();
  });
});

describe('any chat keeps its tail by its conversation id', () => {
  beforeEach(() => resetPhoneKeepForTests());

  it('a Mac chat or a sub-agent reads back its own tail, never another conversation\'s', () => {
    keepChatTranscript('A', 'c1', [entry(1), entry(2)]);
    expect(readKeptChatTranscript('A', 'c1')).toEqual({ items: [entry(1), entry(2)], appChat: false });
    expect(readKeptChatTranscript('A', 'c2')).toBeNull();
    expect(readKeptChatTranscript('B', 'c1')).toBeNull();
  });

  it('an app chat\'s copy says so, so it is drawn under the app-chat rule from its first frame', () => {
    keepChatTranscript('A', 'app1', [entry(1)], { appChat: true });
    expect(readKeptChatTranscript('A', 'app1')?.appChat).toBe(true);
  });

  it('nothing seen = nothing kept, so the open reads the server as before', () => {
    keepChatTranscript('A', 'c1', []);
    expect(readKeptChatTranscript('A', 'c1')).toBeNull();
  });

  it('the Super\'s copy and a chat\'s copy never read each other', () => {
    keepSuperTranscript('A', 's1', [entry(1)]);
    expect(readKeptChatTranscript('A', 's1')).toBeNull();
    keepChatTranscript('A', 'c1', [entry(2)]);
    expect(readKeptSuperTranscript('A', 'c1')).toBeNull();
  });
});

describe('kept avatar pictures', () => {
  it('one key per identity: a project\'s Super, a member in its project', () => {
    expect(superPictureKey('A')).toBe('super:A');
    expect(memberPictureKey('A', 'darwin')).toBe('member:A:darwin');
    expect(memberPictureKey('B', 'darwin')).not.toBe(memberPictureKey('A', 'darwin'));
    expect(superPictureKey(null)).toBeNull();
    expect(memberPictureKey('A', null)).toBeNull();
  });

  it('nothing kept (or no storage) reads as no picture', () => {
    expect(keptPicture(null)).toBeNull();
    expect(keptPicture('super:nowhere')).toBeNull();
  });
});
