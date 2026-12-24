/** The phone says "working" once (owner 2026-12-24, drawing A). The event line: super-event-line.test.ts. */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { BACKGROUND_LINE_AFTER_MS, backgroundWork } from '../../dashboard/src/components/phone/PhoneChatLines.js';
import type { SubAgentRun } from '../../dashboard/src/components/sleepy/chat/chatEntities.js';

const src = (rel: string) => readFileSync(fileURLToPath(new URL(`../../dashboard/src/${rel}`, import.meta.url)), 'utf8');

describe('"working" is said once on the phone', () => {
  const pane = src('components/sleepy/ChatPane.tsx');
  it('the shells box over the composer is the desktop\'s; the phone has a row in the chat, only when no live line speaks', () => {
    expect(pane).toMatch(/\{!glass && \(\s*<BackgroundShellsTray/);
    expect(pane).toMatch(/\{glass && !liveLineShown && !stepsLineLive && !session\.busy && \(\s*<PhoneBackgroundLine/);
  });
  it('the header shows a dot, the composer keeps its idle words', () => {
    expect(src('components/sleepy/AgentSurface.tsx')).toContain("sub={phoneHeadState === 'working' ? '' :");
    expect(src('components/sleepy/chat/Composer.tsx')).toContain('busy && (busyPlaceholder || !glass)');
  });
  it('a background command is drawn only once it lasts; a teammate at once; what ended, never', () => {
    const run = (taskId: string, over: Partial<SubAgentRun>) => ({ taskId, name: taskId, taskType: 'local_bash', status: 'running', startedAt: 0, ...over }) as SubAgentRun;
    const shells = [run('short', { startedAt: 1 }), run('long', {}), run('over', { status: 'completed' })];
    const w = backgroundWork(shells, [run('mate', { startedAt: 29_999 }), run('gone', { status: 'stopped' })], BACKGROUND_LINE_AFTER_MS);
    expect(w.shells.map((r) => r.taskId)).toEqual(['long']);
    expect(w.mates.map((r) => r.taskId)).toEqual(['mate']);
  });
});
