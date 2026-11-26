/**
 * The notch band, r4 (owner, 2026-11-26: "Onayla, böyle kodlansın"): ONE floor, the band the
 * camera sits in IS the notification. Mark + title left of the camera, the button(s) right of
 * it, no description; only a permission grows a second line; at most 560 px.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  BAND_MAX_W, LIST_W, bandSpec, peekFrameSize, peekShape,
} from '../../dashboard/src/components/assistant/notchBand.js';
import type { PeekItem } from '../../dashboard/src/components/assistant/NotchPeek.js';
import type { AutomationPost, Handoff } from '../../dashboard/src/components/assistant/notchModel.js';

const post = (o: Partial<AutomationPost>): PeekItem => ({
  kind: 'post',
  post: {
    key: 'k', vault: 'dreamcontext', slug: 'darwin-gece', title: 'darwin-gece', hasPhoto: false, runId: 'r1', at: '',
    status: 'ok', textFrom: 'post', text: 'TIMEOUT: automation exceeded its 60-minute timeout', needsYou: false, asked: false, newestId: 'e1',
    ...o,
  },
});
const ask = (kind: 'permission' | 'question'): PeekItem => ({
  kind,
  chat: { sessionId: 's1', vault: 'tilki', ask: { id: 'a1', kind, tool: kind === 'permission' ? 'Bash' : undefined, text: 'npm test' } as never },
});

describe('peekShape: every notification is a band, only the hover list is a list', () => {
  it('maps each peek kind', () => {
    expect(peekShape(ask('permission'))).toBe('band');
    expect(peekShape(ask('question'))).toBe('band');
    expect(peekShape(post({}))).toBe('band');
    expect(peekShape({ kind: 'progress', text: 'x', name: 'A', avatar: null })).toBe('band');
    expect(peekShape({ kind: 'summary', chats: [], handoffs: [] })).toBe('list');
  });
});

describe('bandSpec: the table of the approved drawing', () => {
  it('a finished chat: ✓ "<project> finished" / Open, green edge', () => {
    const s = bandSpec({ kind: 'notice', notice: { id: 'n', kind: 'finished', at: 0, vault: 'tilki', sessionId: 's', title: '', lastText: 'a long reply' } as never })!;
    expect(s).toMatchObject({ tone: 'ok', mark: 'ok', titleKey: 'notch.band.finished', name: 'tilki', action: 'open' });
    expect(s.second).toBeUndefined();
  });

  it('a finished hand-off reads the same; a closed one says closed', () => {
    const h = { sessionId: 's', vault: 'tilki', status: 'idle' } as unknown as Handoff;
    expect(bandSpec({ kind: 'finished', handoff: h })).toMatchObject({ tone: 'ok', mark: 'ok', action: 'open' });
  });

  it('a question: pink ? "<project> has a question" / Answer, no question text', () => {
    expect(bandSpec(ask('question'))).toEqual({ tone: 'ask', mark: 'ask', titleKey: 'notch.band.question', name: 'tilki', action: 'answer' });
  });

  it('a permission is the one band with a second line: the tool and the command', () => {
    expect(bandSpec(ask('permission'))).toMatchObject({
      tone: 'ask', mark: 'ask', titleKey: 'notch.band.permission', action: 'allow-deny', second: { tool: 'Bash', text: 'npm test' },
    });
  });

  it('a stopped run: red ✕ "<title> stopped" / Retry, only when it did not answer the owner', () => {
    expect(bandSpec(post({ status: 'failed' }))).toMatchObject({ tone: 'fail', mark: 'fail', titleKey: 'notch.band.stopped', action: 'retry' });
    expect(bandSpec(post({ status: 'timeout' }))!.action).toBe('retry');
    // Re-running a run that answered his message would start the scheduled prompt, not his message.
    expect(bandSpec(post({ status: 'failed', asked: true }))!.action).toBe('open');
  });

  it('a reply to read: "<who> replied" / Open, no face (the avatar is the quiet pill\'s)', () => {
    expect(bandSpec(post({ status: 'ok' }))).toEqual({ tone: 'neutral', mark: null, titleKey: 'notch.band.replied', name: 'darwin-gece', action: 'open' });
  });

  it('an account limit: amber ! band, no button; the hover list has no band', () => {
    expect(bandSpec({ kind: 'notice', notice: { id: 'n', kind: 'account', at: 0, account: 'a', toAccount: null, window: 'weekly', until: null, exhausted: true, vault: null, sessionId: null } })).toMatchObject({ tone: 'warn', mark: 'warn', action: null });
    expect(bandSpec({ kind: 'summary', chats: [], handoffs: [] })).toBeNull();
  });
});

describe('peekFrameSize: the window is the band, never the pill plus a second floor', () => {
  const pill = { width: 200, height: 37 };

  it('a band is its own box: as tall as the housing, no pill row added', () => {
    expect(peekFrameSize('band', { width: 420.4, height: 37 }, pill)).toEqual({ width: 421, height: 37 });
  });

  it('a band is capped at 560 px and never narrower than the pill', () => {
    expect(peekFrameSize('band', { width: 900, height: 37 }, pill).width).toBe(BAND_MAX_W);
    expect(peekFrameSize('band', { width: 120, height: 37 }, pill).width).toBe(200);
  });

  it('the permission band grows down by its second line only', () => {
    expect(peekFrameSize('band', { width: 430, height: 63 }, pill)).toEqual({ width: 430, height: 63 });
  });

  it('the hover list still grows down out of the pill', () => {
    expect(peekFrameSize('list', { width: 300, height: 120 }, pill)).toEqual({ width: LIST_W, height: 157 });
  });
});

describe('notch.css: one floor', () => {
  const css = readFileSync(new URL('../../dashboard/src/components/assistant/notch.css', import.meta.url), 'utf-8');

  it('hides the pill row (avatar, ears) whenever the band shows', () => {
    expect(css).toMatch(/\.dc-notch--band \.dc-notch__pill \{ visibility: hidden; \}/);
  });

  it('lays the band out around the housing, symmetric, at most 560 px, title ellipsed', () => {
    expect(css).toMatch(/grid-template-columns: minmax\(0, 1fr\) var\(--band-gap, 24px\) minmax\(0, 1fr\)/);
    expect(css).toMatch(/max-width: 560px/);
    expect(css).toMatch(/\.dc-band__title \{[^}]*text-overflow: ellipsis/);
  });
});
