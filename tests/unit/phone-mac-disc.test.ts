/**
 * The Mac disc (plan pwa-liquid-glass D12, criterion 2): checking before the first Mac answer,
 * green awake, grey asleep, the turning ring while waking; awake opens the sheet with Theme,
 * Notifications, Install the app, Send log and the voice line (the drawer foot's parts, moved
 * here); asleep hands over to the off page, asking first over unsent words. The theme never
 * writes the Mac's setting from the phone.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from '../../dashboard/node_modules/react/index.js';
import { renderToStaticMarkup } from '../../dashboard/node_modules/react-dom/server.node.js';

const S = vi.hoisted(() => ({ unsent: false, handOff: vi.fn() }));

vi.mock('../../dashboard/src/context/I18nContext.js', () => {
  const t = (k: string) => k;
  return { useI18n: () => ({ t, locale: 'en', setLocale: () => {} }) };
});
vi.mock('../../dashboard/src/context/ThemeContext.js', () => ({ useTheme: () => ({ theme: 'dark', resolved: 'dark', setTheme: () => {} }) }));
vi.mock('../../dashboard/src/lib/unsentText.js', () => ({ hasUnsentText: () => S.unsent }));
vi.mock('../../dashboard/src/components/handsfree/phone/phoneState.js', () => ({
  usePhoneLink: () => ({ state: null, reachable: false }),
  handOffToOffPage: S.handOff,
}));

const { macDiscState, unsentWords, PhoneMacDisc } = await import('../../dashboard/src/components/phone/PhoneMacDisc.js');

const MAC = { battery: { percent: 80, charging: false }, sleepAllowed: false, thermal: { state: null, slowed: 0 }, bagMode: false, startedAt: null, fixedHost: true, wake: true };

beforeEach(() => { S.unsent = false; S.handOff.mockReset(); });

describe('the disc state (D12)', () => {
  it('checking before any Mac answer, awake while reachable, asleep once a Mac stopped answering, waking wins', () => {
    expect(macDiscState({ state: null, reachable: false }, false)).toBe('checking');
    expect(macDiscState({ state: MAC as never, reachable: true }, false)).toBe('awake');
    expect(macDiscState({ state: MAC as never, reachable: false }, false)).toBe('asleep');
    expect(macDiscState({ state: MAC as never, reachable: false }, true)).toBe('waking');
  });
});

describe('the disc and its sheet', () => {
  const disc = (over: Record<string, unknown> = {}) => ({
    link: { state: MAC, reachable: true }, state: 'awake', tap: () => {}, wakeTap: () => {}, open: false, setOpen: () => {}, notice: null, clearNotice: () => {}, ...over,
  });

  it('draws the laptop disc with its state', () => {
    const html = renderToStaticMarkup(createElement(PhoneMacDisc, { disc: disc() as never }));
    expect(html).toContain('data-testid="pg-mac-disc"');
    expect(html).toContain('data-state="awake"');
    expect(html).toContain('pg-mac-disc--awake');
    expect(renderToStaticMarkup(createElement(PhoneMacDisc, { disc: disc({ state: 'asleep' }) as never }))).toContain('phone.mac.asleep');
  });

  it('the sheet holds the drawer foot\'s parts: state, Theme, Notifications, Install, Send log, the voice line', () => {
    const src = readFileSync(join(__dirname, '../../dashboard/src/components/phone/PhoneMacDisc.tsx'), 'utf8');
    // telefon-handsfree-ayir D11 (Superseded row "the sheet holds the drawer foot's parts"): the push row
    // takes the hands-free state (its note says notifications come only while hands-free is on).
    for (const part of ['<InstallApp />', '<PhoneLogSend />', '<PushRow handsfreeOff={hfOff} />', 'pg-theme-${k}', "t('phone.disc.voice')", 'phoneChipView(link.state)']) expect(src).toContain(part);
  });
});

describe('the wake (D12)', () => {
  it('the asleep tap hands over to the off page when nothing is unsent', async () => {
    const { useMacDisc } = await import('../../dashboard/src/components/phone/PhoneMacDisc.js');
    const src = readFileSync(join(__dirname, '../../dashboard/src/components/phone/PhoneMacDisc.tsx'), 'utf8');
    expect(typeof useMacDisc).toBe('function');
    // The ask comes first over unsent words, the hand-over otherwise.
    expect(src).toMatch(/if \(hasUnsentText\(\)\) \{ setNotice\(\{ text: t\('phone\.notice\.unsent'\)/);
    expect(src).toContain('const go = () => handOffToOffPage();');
  });

  it('copies what the composers and the queue hold', () => {
    const root = {
      querySelectorAll: (sel: string) => (sel === 'textarea'
        ? [{ value: ' half a thought ' }, { value: '' }]
        : [{ getAttribute: () => 'queued one' }]),
    } as unknown as ParentNode;
    expect(unsentWords(root)).toBe('half a thought\n\nqueued one');
  });

  it('phoneState gains only the export (C6)', () => {
    const src = readFileSync(join(__dirname, '../../dashboard/src/components/handsfree/phone/phoneState.ts'), 'utf8');
    expect(src).toContain('export function handOffToOffPage(): void {');
  });

  it('the phone never writes the Mac\'s theme setting', () => {
    const src = readFileSync(join(__dirname, '../../dashboard/src/context/ThemeContext.tsx'), 'utf8');
    expect(src).toMatch(/if \(isMacPhoneSurface\(\)\) return;\s*void api\.post\('\/launcher\/ui-settings'/);
  });
});
