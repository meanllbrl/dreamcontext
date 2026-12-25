import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { THREAD_FEED_MIN, THREAD_PANEL_MIN, threadPanelLayout, threadPanelOver } from '../../dashboard/src/components/threads/threadPanelWidth.js';
import { coerceLauncherUiPartial, THREAD_PANEL_WIDTH_MIN } from '../../src/server/routes/launcher.js';

const read = (p: string) => readFileSync(`dashboard/src/${p}`, 'utf-8');

describe('the thread panel width', () => {
  it('opens at the default, smaller on a compact window', () => {
    expect(threadPanelLayout(1600, null, false).width).toBe(560);
    expect(threadPanelLayout(1600, 0, true).width).toBe(440);
  });

  it('keeps both the feed and the panel usable, with no fixed upper cap', () => {
    expect(threadPanelLayout(2600, 1800, false).width).toBe(1800);
    expect(threadPanelLayout(1000, 1800, false).width).toBe(1000 - THREAD_FEED_MIN);
    expect(threadPanelLayout(1000, 10, false).width).toBe(THREAD_PANEL_MIN);
  });

  it('shrinks in a smaller window without losing the chosen width', () => {
    expect(threadPanelLayout(900, 700, false).width).toBe(540);
    expect(threadPanelLayout(1600, 700, false).width).toBe(700);
  });

  it('lies over the feed when there is no room for both', () => {
    expect(threadPanelOver(679)).toBe(true);
    expect(threadPanelOver(680)).toBe(false);
    expect(threadPanelOver(null)).toBe(false);
  });

  it('is stored on the Mac: 0 is the default again', () => {
    expect(THREAD_PANEL_WIDTH_MIN).toBe(THREAD_PANEL_MIN);
    expect(coerceLauncherUiPartial({ threadPanelWidth: 700.4 }).threadPanelWidth).toBe(700);
    expect(coerceLauncherUiPartial({ threadPanelWidth: 10 }).threadPanelWidth).toBe(THREAD_PANEL_MIN);
    expect(coerceLauncherUiPartial({ threadPanelWidth: 0 }).threadPanelWidth).toBe(0);
    expect(coerceLauncherUiPartial({ threadPanelWidth: '700' })).toEqual({});
  });

  it('has a focusable separator, absent on the phone and on a panel laid over the feed', () => {
    const hook = read('components/threads/useThreadPanelEdge.tsx');
    expect(hook).toMatch(/className="tw-edge" role="separator" aria-orientation="vertical" tabIndex=\{0\}/);
    expect(hook).toMatch(/onDoubleClick=\{\(\) => keep\(0\)\}/);
    expect(read('components/threads/ThreadsInstance.tsx')).toMatch(/useThreadPanelEdge\(windowRef, !phone && !overlayNarrow\)/);
  });
});

describe('the reply and feed boxes follow their height handle', () => {
  it('measure their ceiling on the column, not on their own wrapper', () => {
    expect(read('components/sleepy/chat/composerHeight.ts')).toMatch(/closest\('\[data-composer-pane\]'\) \?\? root\?\.closest\('\.chat-pane'\)/);
    expect(read('components/sleepy/chat/Composer.tsx')).not.toMatch(/closest\('\.chat-pane'\) as HTMLElement/);
    expect(read('components/threads/ThreadsFeed.tsx')).toMatch(/data-composer-pane=\{ownsComposer \? '' : undefined\}/);
    expect(read('components/threads/ThreadPanel.tsx')).toMatch(/data-composer-pane=\{phone \? undefined : ''\}/);
  });
});
