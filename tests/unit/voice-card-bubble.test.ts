/**
 * An agent's `dream-voice` answer is a real voice message in the app chat (owner 2026-12-12:
 * "Sesli mesaj bana sesli mesaj olarak gelmiyor. Dinleyemiyorum."):
 *  - the card is the owner's own voice bubble (`PhoneVoiceBubble`), on the answer's side, with no
 *    sent tick, its title and words under it;
 *  - while its voice is made the play button waits (a spinner, the length "…");
 *  - the phone may ask for it (the route is no longer laptop-only) and play the stored file;
 *  - the play button and the fold earn a haptic tick (iOS has no navigator.vibrate).
 */
import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { createElement } from '../../dashboard/node_modules/react/index.js';
import { renderToStaticMarkup } from '../../dashboard/node_modules/react-dom/server.node.js';

vi.mock('../../dashboard/src/context/I18nContext.js', () => ({
  useI18n: () => ({ locale: 'en', setLocale: () => {}, t: (key: string) => key }),
  I18nProvider: ({ children }: { children: unknown }) => children,
}));

const { VoiceCard } = await import('../../dashboard/src/components/sleepy/chat/VoiceCard.js');
const { PhoneVoiceBubble } = await import('../../dashboard/src/components/phone/PhoneVoiceBubble.js');
const { phoneAllows, setPhoneSurfaceForTests } = await import('../../dashboard/src/lib/phoneSurface.js');
const { hapticKindFor } = await import('../../dashboard/src/lib/haptics.js');

describe('a dream-voice answer is the owner\'s voice bubble', () => {
  it('draws the bubble (play, wave, length) with its title and words, waiting while the voice is made', () => {
    const html = renderToStaticMarkup(createElement(VoiceCard as never, { title: 'Bugün ne yaptım', text: 'Bugün iki büyük iş bitti.' } as never));
    expect(html).toContain('data-testid="chat-voice-card"');
    expect(html).toContain('data-testid="pg-voice-bubble"');
    expect(html).toContain('data-from="agent"');
    expect(html).toContain('class="pg-voice-play"');
    expect(html).toContain('class="pg-voice-wave"');
    expect(html).toMatch(/class="pg-voice-len">…</);
    expect(html).toContain('pg-voice-spin');
    expect(html).toContain('Bugün ne yaptım');
    expect(html).toContain('Bugün iki büyük iş bitti.');
    // An agent's answer carries no "sent" tick and is not the owner's tinted bubble.
    expect(html).not.toContain('pg-bubble-meta');
    expect(html).not.toContain('chat-msg-user-bubble');
  });

  it('a long answer is folded under the audio and opens with one tap', () => {
    const html = renderToStaticMarkup(createElement(VoiceCard as never, { title: '', text: 'söz '.repeat(120) } as never));
    expect(html).toContain('voicecard.more');
    expect(html).toContain('aria-expanded="false"');
  });

  it('a ready voice plays the stored file: its length shows, the button is live', () => {
    const html = renderToStaticMarkup(createElement(PhoneVoiceBubble as never, { take: { ref: 's', ms: 26_000, url: '/api/agent/voice/summary/0123456789abcdef0123456789abcdef/audio' }, ts: 0, from: 'agent' } as never));
    expect(html).toMatch(/class="pg-voice-len">0:26</);
    expect(html).not.toContain('disabled');
  });

  it('the owner\'s own bubble is unchanged: tinted, with its sent tick', () => {
    const html = renderToStaticMarkup(createElement(PhoneVoiceBubble as never, { take: { ref: 'r', ms: 1000, url: '/x' }, ts: Date.now() } as never));
    expect(html).toContain('chat-msg-user-bubble pg-voice-bubble');
    expect(html).toContain('pg-bubble-meta');
  });

  it('the phone may ask for the voice and play it (no longer laptop-only)', () => {
    setPhoneSurfaceForTests('mac');
    try {
      expect(phoneAllows('POST', '/api/agent/voice/summary')).toBe(true);
      expect(phoneAllows('GET', '/api/agent/voice/summary/0123456789abcdef0123456789abcdef/audio')).toBe(true);
    } finally { setPhoneSurfaceForTests(null); }
  });

  it('the play button and the fold earn a haptic tick', () => {
    const src = readFileSync('dashboard/src/components/phone/PhoneVoiceBubble.tsx', 'utf8');
    expect(src).toMatch(/className="pg-voice-play" data-haptic="light"/);
    const card = readFileSync('dashboard/src/components/sleepy/chat/VoiceCard.tsx', 'utf8');
    expect(card).toMatch(/className="chat-voice-more" data-haptic="selection"/);
    const el = { closest: (sel: string) => (sel === '[data-haptic]' ? { getAttribute: () => 'light' } : null) } as unknown as Element;
    expect(hapticKindFor(el)).toBe('light');
  });

  it('a voice that cannot be made says why in one line and keeps the text (no silent break)', () => {
    const card = readFileSync('dashboard/src/components/sleepy/chat/VoiceCard.tsx', 'utf8');
    expect(card).toMatch(/t\(`voicecard\.why\.\$\{why\}`\)/);
    const i18n = readFileSync('dashboard/src/context/I18nContext.tsx', 'utf8');
    for (const why of ['no_key', 'failed', 'too_long', 'nothing_speakable']) {
      expect(i18n.match(new RegExp(`'voicecard\\.why\\.${why}'`, 'g'))?.length, why).toBe(2);
    }
  });
});
