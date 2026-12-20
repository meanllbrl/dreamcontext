/**
 * The page under the window's first Chat is not built while that Chat covers it
 * (dashboard/src/components/layout/useCoveredPageHold.ts, lib/chatRestoreOpen.ts). What is under
 * test is WHEN it lets go: the moment the page can be seen or is asked for, and never later than
 * its cap when Chat never comes.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { coverAfter, landAfterCap, pageStaysHeld, startsUnderFirstChat, type CoverState } from '../../dashboard/src/components/layout/useCoveredPageHold';
import {
  chatRestoreDone, markChatRestoreDone, onChatRestoreDone, resetChatRestoreForTests,
} from '../../dashboard/src/lib/chatRestoreOpen';
import { markOpenedForLink, markPageRequested, pageWinsOverChat, resetWindowLaunchForTests } from '../../dashboard/src/lib/windowLaunch';

const held: CoverState = { held: true, sawOpen: false };
const underChat: CoverState = { held: true, sawOpen: true };

afterEach(() => { resetChatRestoreForTests(); resetWindowLaunchForTests(); });

describe('the hold rule', () => {
  it('a restore that did not open Chat lets the page go; one that did keeps it held', () => {
    expect(coverAfter(held, { kind: 'restore', opened: false }).held).toBe(false);
    expect(coverAfter(held, { kind: 'restore', opened: true }).held).toBe(true);
  });

  it('Chat opening keeps it held; Chat closing after it opened lets it go', () => {
    const open = coverAfter(held, { kind: 'chat', open: true });
    expect(open).toEqual(underChat);
    // The first render, before Chat has ever opened, does not let go.
    expect(coverAfter(held, { kind: 'chat', open: false }).held).toBe(true);
    expect(coverAfter(open, { kind: 'chat', open: false }).held).toBe(false);
  });

  it('any navigation lets it go, under Chat or not', () => {
    expect(coverAfter(held, { kind: 'nav' }).held).toBe(false);
    expect(coverAfter(underChat, { kind: 'nav' }).held).toBe(false);
  });

  it('the cap lets go a page whose Chat never came, never one under an open Chat', () => {
    expect(coverAfter(held, { kind: 'cap' }).held).toBe(false);
    expect(coverAfter(underChat, { kind: 'cap' }).held).toBe(true);
  });

  it('once let go it is never held again', () => {
    const free = coverAfter(held, { kind: 'nav' });
    expect(coverAfter(free, { kind: 'chat', open: true }).held).toBe(false);
    expect(coverAfter(free, { kind: 'restore', opened: true }).held).toBe(false);
  });
});

describe('the restore answer, once per window', () => {
  it('is told once; a listener added later hears it at once', () => {
    const heard: boolean[] = [];
    const off = onChatRestoreDone((o) => heard.push(o));
    expect(chatRestoreDone()).toBe(false);
    markChatRestoreDone(true);
    markChatRestoreDone(false);
    expect(heard).toEqual([true]);
    off();
    onChatRestoreDone((o) => heard.push(o));
    expect(heard).toEqual([true, true]);
    expect(chatRestoreDone()).toBe(true);
  });

  it('an unsubscribed listener hears nothing', () => {
    const heard: boolean[] = [];
    onChatRestoreDone((o) => heard.push(o))();
    markChatRestoreDone(false);
    expect(heard).toEqual([]);
  });

  it('only the new shell\'s active, shown project starts held, and only before the restore', () => {
    expect(startsUnderFirstChat(true, true, false)).toBe(true);
    expect(startsUnderFirstChat(false, true, false)).toBe(false);
    expect(startsUnderFirstChat(true, false, false)).toBe(false);
    expect(startsUnderFirstChat(true, true, true)).toBe(false);
    markChatRestoreDone(true);
    expect(startsUnderFirstChat(true, true, false)).toBe(false);
  });

  it('a window opened on a named page (`?page=`) or to land a link never starts held: that page was asked for', () => {
    expect(pageWinsOverChat()).toBe(false);
    markPageRequested();
    expect(pageWinsOverChat()).toBe(true);
    expect(startsUnderFirstChat(true, true, false)).toBe(false);
    resetWindowLaunchForTests();
    markOpenedForLink();
    expect(startsUnderFirstChat(true, true, false)).toBe(false);
  });
});

describe('a navigation release never builds the page held under Chat', () => {
  it('marks a release by navigation, and only that one', () => {
    expect(coverAfter(underChat, { kind: 'nav' })).toEqual({ held: false, sawOpen: true, byNav: true });
    expect(coverAfter(underChat, { kind: 'chat', open: false }).byNav).toBeUndefined();
    expect(coverAfter(held, { kind: 'cap' }).byNav).toBeUndefined();
  });

  it('stays held until the navigation that let it go is on screen', () => {
    const free = coverAfter(underChat, { kind: 'nav' });
    // Asked (nonce 1 -> 2), the new page still landing in the background: the old one stays unbuilt.
    expect(pageStaysHeld(free, 1, 2, 1)).toBe(true);
    // Landed: the page shown is the asked one.
    expect(pageStaysHeld(free, 1, 2, 2)).toBe(false);
  });

  it('a release that is not a navigation builds the page at once', () => {
    expect(pageStaysHeld(coverAfter(underChat, { kind: 'chat', open: false }), 1, 1, 1)).toBe(false);
    expect(pageStaysHeld(coverAfter(held, { kind: 'restore', opened: false }), 1, 1, 1)).toBe(false);
  });

  it('while held, a navigation not yet told keeps it held either way', () => {
    expect(pageStaysHeld(underChat, 1, 1, 1)).toBe(true);
    expect(pageStaysHeld(underChat, 1, 2, 1)).toBe(true);
  });
});

describe('every release lands within the page switch bound', () => {
  it('the forced landing applies the release while the page is still held, and nothing once it landed', () => {
    const release = coverAfter(underChat, { kind: 'chat', open: false });
    expect(landAfterCap(underChat, release)).toBe(release);
    const landed = { held: false, sawOpen: true };
    expect(landAfterCap(landed, release)).toBe(landed);
  });
});
