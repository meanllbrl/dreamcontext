/**
 * The voice message speed chip: tap steps 1x -> 1.5x -> 2x -> 1x, the choice is kept on the
 * device, the pitch stays natural, and the chip lives in the ONE shared bubble.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement } from '../../dashboard/node_modules/react/index.js';
import { renderToStaticMarkup } from '../../dashboard/node_modules/react-dom/server.node.js';

vi.mock('../../dashboard/src/context/I18nContext.js', () => ({
  useI18n: () => ({ locale: 'en', setLocale: () => {}, t: (key: string) => key }),
  I18nProvider: ({ children }: { children: unknown }) => children,
}));

const { nextSpeed, readSpeed, saveSpeed, speedLabel, applySpeed, SPEED_KEY } = await import('../../dashboard/src/lib/voice/playbackSpeed.js');
const { PhoneVoiceBubble } = await import('../../dashboard/src/components/phone/PhoneVoiceBubble.js');

function fakeStorage(): void {
  const m = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => { m.set(k, v); },
  });
}

describe('voice message speed', () => {
  beforeEach(() => { fakeStorage(); });

  it('cycles 1x, 1.5x, 2x, then back to 1x', () => {
    expect(nextSpeed(1)).toBe(1.5);
    expect(nextSpeed(1.5)).toBe(2);
    expect(nextSpeed(2)).toBe(1);
    expect(speedLabel(1.5)).toBe('1.5x');
  });

  it('remembers the choice and ignores a bad stored value', () => {
    expect(readSpeed()).toBe(1);
    saveSpeed(2);
    expect(localStorage.getItem(SPEED_KEY)).toBe('2');
    expect(readSpeed()).toBe(2);
    localStorage.setItem(SPEED_KEY, '3');
    expect(readSpeed()).toBe(1);
  });

  it('sets the rate with the pitch kept natural', () => {
    const a = { playbackRate: 1, preservesPitch: false } as HTMLAudioElement;
    applySpeed(a, 1.5);
    expect(a.playbackRate).toBe(1.5);
    expect(a.preservesPitch).toBe(true);
  });

  it('the shared bubble draws the chip at the remembered speed', () => {
    saveSpeed(1.5);
    const html = renderToStaticMarkup(createElement(PhoneVoiceBubble as never, { take: { ref: 'x', ms: 17000 }, ts: 0, from: 'agent' } as never));
    expect(html).toContain('data-testid="pg-voice-speed"');
    expect(html).toContain('data-haptic="selection"');
    expect(html).toContain('>1.5x<');
  });
});
