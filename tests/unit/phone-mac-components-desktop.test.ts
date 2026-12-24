/**
 * Every structural phone change to shared chat code renders the Mac as before at `desktop` (plan
 * pwa-liquid-glass C5): with no `data-phone-glass` on the body, the shared components draw no
 * glass part. Rendered where the component renders standalone; the rest are held by their gate.
 */
import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { createElement } from '../../dashboard/node_modules/react/index.js';
import { renderToStaticMarkup } from '../../dashboard/node_modules/react-dom/server.node.js';

vi.mock('../../dashboard/src/context/I18nContext.js', () => ({
  useI18n: () => ({ locale: 'en', setLocale: () => {}, t: (key: string) => key }),
  I18nProvider: ({ children }: { children: unknown }) => children,
}));
vi.mock('../../dashboard/src/context/VaultContext.js', () => ({
  useVaultId: () => ({ vault: 'v' }),
  useApi: () => ({}),
}));

const { readPhoneGlass } = await import('../../dashboard/src/hooks/usePhoneLayout.js');
const { PresentRow } = await import('../../dashboard/src/components/sleepy/chat/PresentRow.js');

const read = (p: string) => readFileSync(`dashboard/src/components/${p}`, 'utf8');

describe('at desktop the shared chat code draws no glass part', () => {
  it('the switch is off without the body attribute', () => {
    expect(readPhoneGlass()).toBe(false);
  });
  it('PresentRow: the Mac row, "shown earlier", no preview grid, no glass mark', () => {
    const html = renderToStaticMarkup(createElement(PresentRow as never, {
      row: { kind: 'present', id: 'p1', title: 'Shots', paths: ['a.png', 'b.png'], kinds: ['image', 'image'] }, session: 's',
    } as never));
    expect(html).toContain('class="chat-present-row"');
    expect(html).toContain('shown earlier');
    expect(html).not.toContain('pg-');
    expect(html).not.toContain('data-glass');
  });
  it('each other change sits behind the glass gate', () => {
    const ti = read('sleepy/chat/TranscriptItem.tsx');
    expect(ti).toMatch(/glass && takeAudio && text \? <PhoneVoiceBubble/);
    expect(ti).toMatch(/\{glass && <PhoneBubbleMeta ts=\{item\.ts\} sending=\{sending\} \/>\}/);
    const pane = read('sleepy/ChatPane.tsx');
    expect(pane).toMatch(/const dayNodes = \(seg: RunSegment<ChatItem>\): React\.ReactNode\[\] => \{\n\s*if \(!glass\) return \[\];/);
    const cmp = read('sleepy/chat/Composer.tsx');
    expect(cmp).toMatch(/data-glass-text=\{glass \? \(hasSendableContent \|\| !voiceEnabled \? '1' : '0'\) : undefined\}/);
    expect(cmp).toMatch(/const parkable = !connected && !unavailable && \(glass \|\| session\.status === 'connecting'\);/);
    expect(cmp).toMatch(/if \(glass && take && take\.text === text && takeAudioRef\.current\?\.ref === take\.ref && /);
    const panel = read('sleepy/chat/ChatSidePanel.tsx');
    expect(panel).toMatch(/\{sheetP && !glass && \(/);
    const bag = read('handsfree/phone/PhoneBagNote.tsx');
    expect(bag).toMatch(/if \(glass\) \{/);
  });
});
