/**
 * The phone's navigation feel (owner 2026-12-06, findings 2, 4, 7, 8 and his Telegram comparison):
 * the left-edge back's pure decision, and the source facts that keep the shell honest: a row in
 * another project is prepared out of sight on the glass phone, the old chat-to-chat swipe is off
 * there, the stage strip is not drawn on the glass phone, and a resumed chat is never "empty".
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { EDGE_BACK_COMMIT, edgeBackCommits } from '../../dashboard/src/components/phone/usePhoneEdgeBack';

const read = (p: string) => readFileSync(join(__dirname, '../../dashboard/src', p), 'utf8');

describe('the left-edge back (usePhoneEdgeBack)', () => {
  it('goes back past a third of the width, or on a flick', () => {
    expect(edgeBackCommits(390 * EDGE_BACK_COMMIT, 390, 0)).toBe(true);
    expect(edgeBackCommits(100, 390, 0.1)).toBe(false);
    expect(edgeBackCommits(60, 390, 0.9)).toBe(true);
    expect(edgeBackCommits(30, 390, 2)).toBe(false);
  });
  it('never on a drag to the left or a zero width', () => {
    expect(edgeBackCommits(-200, 390, 1)).toBe(false);
    expect(edgeBackCommits(200, 0, 1)).toBe(false);
  });
});

describe('the shell (WindowChrome, AgentSurface, ChatPane)', () => {
  const chrome = read('components/layout/WindowChrome.tsx');
  it('prepares another project out of sight on the glass phone too', () => {
    expect(chrome).toContain('(!deviceShell || glass) && vault !== activeRef.current');
    expect(chrome).toMatch(/void trackedIntent\(vault, intent, \{ prepare: elsewhere \}\)/);
    // A row tap on the phone moves on at once (`opens`); any other move elsewhere waits to land.
    expect(chrome).toContain('if (!homeDocked && (!elsewhere || opens)) closeOverlay();');
  });
  it('turns the left-edge back on only for the phone with a chat on screen', () => {
    expect(chrome).toContain("usePhoneEdgeBack({ enabled: glass && phoneLayout === 'phone' && backMarkOn");
  });
  it('has no chat-to-chat swipe on the glass phone', () => {
    expect(read('components/sleepy/AgentSurface.tsx')).toContain("enabled: macPhone && phoneLayout === 'desktop',");
  });
  it('draws no stage strip on the glass phone and no empty state before a resumed history', () => {
    const pane = read('components/sleepy/ChatPane.tsx');
    expect(pane).toContain('if (remoteDesktop || glass) return null;');
    expect(pane).toContain('const isEmpty = !working && !conv.historyPending');
  });
});
