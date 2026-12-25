/**
 * telefon-handsfree-ayir, drawing A (criteria 7, 11, 12): the Mac sheet shows the phone link and
 * hands-free as two cards. "Telefon" is bağlı, bağlanıyor or bağlanamıyor + why, whatever
 * hands-free is doing; "Eller serbest" says what it is (lid, Telegram, voice, notifications).
 * Pairing is one `/pair` owner act that never turns hands-free on and never asks for the
 * administrator password; the first "Şimdi aç" does. The phone's Mac sheet says "Mac açık ·
 * Eller serbest kapalı" with hands-free off, and an older server's payload reads as on.
 */
import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from '../../dashboard/node_modules/react/index.js';
import { renderToStaticMarkup } from '../../dashboard/node_modules/react-dom/server.node.js';

const S = vi.hoisted(() => ({ status: null as unknown }));

vi.mock('../../dashboard/src/context/I18nContext.js', () => {
  const t = (k: string) => k;
  return { useI18n: () => ({ t, locale: 'en', setLocale: () => {} }) };
});
vi.mock('../../dashboard/src/components/handsfree/macStore.js', () => ({
  useMacStatus: () => S.status,
  refreshMacStatus: async () => S.status,
  readMacStatusFresh: async () => S.status,
  macDevices: async () => [],
  macAction: async () => ({ ok: true, value: {} }),
}));
vi.mock('../../dashboard/src/lib/desktop.js', () => ({ confirmAction: async () => false, isDesktop: () => true }));

const { MacPanel } = await import('../../dashboard/src/components/handsfree/MacPanel.js');
const { parsePhonePayload } = await import('../../dashboard/src/components/handsfree/phone/phoneState.js');
const { phoneChipView } = await import('../../dashboard/src/components/handsfree/phone/PhoneChip.js');

const ROOT = join(__dirname, '..', '..', 'dashboard', 'src');
const PANEL = readFileSync(join(ROOT, 'components', 'handsfree', 'MacPanel.tsx'), 'utf-8');
const DISC = readFileSync(join(ROOT, 'components', 'phone', 'PhoneMacDisc.tsx'), 'utf-8');
const I18N = readFileSync(join(ROOT, 'context', 'I18nContext.tsx'), 'utf-8');

const HOST = 'k7m2q6xw4b.dreamcontext.app';

function status(over: Record<string, unknown> = {}) {
  return {
    phase: 'off', mode: null, addressReason: null, fixedHostname: null, url: null,
    phone: { phase: 'up', url: `https://${HOST}`, mode: 'lease', reason: null },
    startedAt: null, battery: { percent: null, charging: true }, sleepAllowed: false, deviceCount: 1, lastError: null,
    exposedVaults: [], thermal: { state: null, slowed: 0 }, bagMode: false,
    setup: { sudoers: true, passphrase: true, passphraseKept: true },
    address: { slug: 'k7m2q6xw4b', hostname: HOST },
    ...over,
  };
}

function render(over: Record<string, unknown> = {}): string {
  S.status = status(over);
  return renderToStaticMarkup(createElement(MacPanel));
}

describe('the Telefon card (criterion 12)', () => {
  it('bağlı: the link is up with hands-free off; the host is shown and the hands-free card says what it is', () => {
    const html = render();
    expect(html).toContain('data-testid="hf-mac-phone-row" data-phase="up"');
    expect(html).toMatch(/data-testid="hf-mac-phone-badge"[^>]*>.*handsfree\.mac\.phoneRowUp/);
    expect(html).toContain(`data-testid="hf-mac-phone-host">${HOST}<`);
    expect(html).toContain('handsfree.mac.phoneRowLine');
    // Hands-free is its own card, off, with its one line (drawing A).
    expect(html).toContain('data-testid="hf-mac-live">handsfree.mac.badgeOff<');
    expect(html).toContain('data-testid="hf-mac-state-line">handsfree.mac.hfLine<');
    // End review r1 (drawn-design-not-rendered): a neutral card with a visible title, as drawn.
    expect(html).toContain('data-testid="hf-mac-hf-title">handsfree.mac.hfTitle<');
    expect(html).toMatch(/class="hf-card hf-mac-state" data-testid="hf-mac-hero"/);
    expect(html).toMatch(/data-testid="hf-mac-hero"[\s\S]*data-testid="handsfree-mark"/);
    // The card above names the address: no second address card while not pairing.
    expect(html).not.toContain('data-testid="hf-mac-address-card"');
    // The Telefon card comes first.
    expect(html.indexOf('hf-mac-phone-row')).toBeLessThan(html.indexOf('hf-mac-hero'));
  });

  it('bağlanıyor while the link comes up', () => {
    const html = render({ phone: { phase: 'starting', url: null, mode: null, reason: null } });
    expect(html).toContain('data-phase="starting"');
    expect(html).toContain('handsfree.mac.phoneRowStarting');
    expect(html).not.toContain('data-testid="hf-mac-phone-why"');
    expect(html).toContain('data-testid="hf-mac-phone-line"');
  });

  it('bağlanamıyor + why while it retries; no reason says it keeps trying', () => {
    const html = render({ phone: { phase: 'retrying', url: null, mode: null, reason: 'edge_unreachable' } });
    expect(html).toContain('data-phase="retrying"');
    expect(html).toContain('handsfree.mac.phoneRowRetrying');
    expect(html).toContain('data-testid="hf-mac-phone-why">handsfree.mac.phoneRowReason.edge_unreachable<');
    // The permanent address is still named while it retries.
    expect(html).toContain(`data-testid="hf-mac-phone-host">${HOST}<`);
    // The "always connects" line only while it holds (end review r1 Minor).
    expect(html).not.toContain('data-testid="hf-mac-phone-line"');
    const bare = render({ phone: { phase: 'retrying', url: null, mode: null, reason: null } });
    expect(bare).toContain('data-testid="hf-mac-phone-why">handsfree.mac.phoneRowTrying<');
  });

  it('offers the one line to copy only when the server has one', () => {
    const bad = { phase: 'retrying', url: null, mode: null, reason: 'tunnel_blocked', detail: 'dreamcontext 1 · x' };
    expect(render({ phone: bad })).toContain('data-testid="hf-mac-copy-detail"');
    expect(render()).not.toContain('hf-mac-copy-detail');
  });

  it('every link reason has its line in both languages', () => {
    for (const r of ['edge_unreachable', 'edge_full', 'banned', 'client_too_old', 'clock_skew', 'lease_budget', 'lease_unreachable', 'edge_error', 'program_download', 'tunnel_blocked', 'tunnel_failed', 'listener_failed', 'slow']) {
      const key = `handsfree.mac.phoneRowReason.${r}`;
      expect(I18N.split(`'${key}':`).length - 1, key).toBe(2);
    }
    for (const key of ['phoneRowTitle', 'phoneRowUp', 'phoneRowStarting', 'phoneRowRetrying', 'phoneRowOff', 'phoneRowLine', 'phoneRowTrying', 'hfLine', 'hfTitle']) {
      expect(I18N.split(`'handsfree.mac.${key}':`).length - 1, key).toBe(2);
    }
  });

  it('hands-free on: the phone card stays as it was, the run shows its power line', () => {
    const html = render({ phase: 'on', mode: 'lease', url: `https://${HOST}`, battery: { percent: 80, charging: false } });
    expect(html).toContain('data-testid="hf-mac-phone-row" data-phase="up"');
    expect(html).toContain('data-testid="hf-mac-power"');
    expect(html).not.toContain('data-testid="hf-mac-state-line"');
  });

  it('the drawn copy, no em dashes; the lines that said the phone opens or closes the Mac are gone', () => {
    expect(I18N).toContain("'handsfree.mac.phoneRowLine': 'dreamcontext açıkken telefonun her zaman bağlanır. Bu adrese yalnız bağladığın telefonlar girer.'");
    expect(I18N).toContain(`'handsfree.mac.hfLine': "Açınca kapak kapalıyken Mac uyanık kalır; sana Telegram'dan, sesle ve bildirimle ulaşırım."`);
    expect(I18N).not.toMatch(/kimse ulaşamaz/);
    expect(I18N).not.toMatch(/'handsfree\.mac\.(offLine|offLineNoWake|badgeWoken|badgeWaiting|bounds)':/);
    for (const key of ['pairLead', 'addressForever']) {
      const lines = I18N.split('\n').filter((l) => l.includes(`'handsfree.mac.${key}':`));
      expect(lines, key).toHaveLength(2);
      for (const l of lines) {
        expect(l, key).not.toMatch(/opens (the|your) Mac by itself|kendiliğinden açılır|kendiliğinden açar|closes it|kapanır/);
        expect(l, key).not.toContain('—');
      }
    }
  });
});

describe('pairing is one owner act; the administrator prompt comes with "Şimdi aç" (criterion 7)', () => {
  const pair = PANEL.slice(PANEL.indexOf('const pair = async () => {'), PANEL.indexOf('/** The pairing QR on the address'));
  const openNow = PANEL.slice(PANEL.indexOf('const openNow = async () => {'), PANEL.indexOf('const stop = async'));

  it('the pairing tap posts /pair with the owner key and nothing else', () => {
    expect(pair).toContain("macAction<MacPairAnswer>('post', 'pair', {}, { owner: true })");
    expect(pair).not.toMatch(/'setup'|'start'|'address'|pairing: true/);
  });

  it('"Şimdi aç" runs setup first only when the sleep permission or passphrase is missing', () => {
    expect(openNow.indexOf("'setup'")).toBeGreaterThan(-1);
    expect(openNow.indexOf('if (!ready)')).toBeLessThan(openNow.indexOf("'setup'"));
    expect(openNow.indexOf("'setup'")).toBeLessThan(openNow.indexOf("'start', 'post', 'start'"));
  });

  it('"Vazgeç" closes the pairing window on the server (its QR dies), never stops hands-free', () => {
    const cancel = PANEL.slice(PANEL.indexOf('const cancelPair = async () => {'), PANEL.indexOf('const openNow'));
    // Superseded row (end review r1 nit): its own busy key.
    expect(cancel).toContain("call('cancelPair', 'post', 'pair/cancel', {}, true)");
    expect(cancel).not.toMatch(/'stop'/);
  });

  it('the first-time card no longer warns about the administrator prompt; the off state does while the permission is missing', () => {
    const firstCard = PANEL.slice(PANEL.indexOf('{firstTime ? ('), PANEL.indexOf(') : (\n        <>'));
    expect(firstCard).toContain("data-testid=\"hf-mac-pair\"");
    expect(firstCard).not.toContain('adminOnce');
    const noPermission = render({ setup: { sudoers: false, passphrase: true, passphraseKept: true } });
    expect(noPermission).toContain('data-testid="hf-mac-admin-once"');
    expect(render()).not.toContain('data-testid="hf-mac-admin-once"');
  });
});

describe("the phone's Mac sheet with hands-free off (criterion 11)", () => {
  const base = { mode: 'mac', battery: { percent: null, charging: true }, sleepAllowed: false, thermal: { state: null, slowed: 0 }, bagMode: false, startedAt: null };

  it('the payload carries hands-free; an older server (no field) reads as on', () => {
    expect(parsePhonePayload({ ...base, handsfree: false })?.handsfree).toBe(false);
    expect(parsePhonePayload({ ...base, handsfree: true })?.handsfree).toBe(true);
    expect(parsePhonePayload(base)?.handsfree).toBe(true);
  });

  it('the chip says "Mac açık · Eller serbest kapalı" first; on, today\'s lines', () => {
    const off = parsePhonePayload({ ...base, handsfree: false, sleepAllowed: true })!;
    expect(phoneChipView(off)).toEqual({ mac: 'ok', key: 'phone.disc.hfOff', pct: null });
    const on = parsePhonePayload({ ...base, battery: { percent: 40, charging: false } })!;
    expect(phoneChipView(on)).toEqual({ mac: 'ok', key: 'handsfree.mac.chipBattery', pct: 40 });
  });

  it('the sheet adds the lid line and the notifications line only with hands-free off', () => {
    expect(DISC).toContain("const hfOff = link.state?.handsfree === false;");
    expect(DISC).toMatch(/\{hfOff \? <p className="pg-disc-note" data-testid="pg-disc-hf-off-note">\{t\('phone\.disc\.hfOffNote'\)\}<\/p> : null\}/);
    expect(DISC).toMatch(/\{handsfreeOff \? <p className="pg-disc-note" data-testid="pg-disc-push-note">\{t\('phone\.disc\.pushNote'\)\}<\/p> : null\}/);
    expect(I18N).toContain("'phone.disc.hfOff': 'Mac açık · Eller serbest kapalı',");
    expect(I18N).toContain("'phone.disc.hfOffNote': 'Kapak kapanınca Mac uyur.',");
    expect(I18N).toContain("'phone.disc.pushNote': 'Uygulama açıkken bildirimler hep burada gelir. Kilitli telefona yalnız Eller serbest açıkken gider.',");
    for (const key of ['phone.disc.hfOff', 'phone.disc.hfOffNote', 'phone.disc.pushNote']) expect(I18N.split(`'${key}':`).length - 1, key).toBe(2);
  });
});
