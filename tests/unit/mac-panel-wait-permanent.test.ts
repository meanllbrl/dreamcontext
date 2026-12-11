/**
 * 7 Dec: "Telefonu bağla" on a run that came up on a temporary address. The QR waits for the
 * permanent address only while the Mac can still get it back; a reason no retry fixes (banned,
 * an old client) says what to do instead of "a few minutes" forever.
 * The gate reads what this very tap registered, never the state from before it.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isStuckReason, waitsForPermanent, STUCK_LINES } from '../../dashboard/src/components/handsfree/macAddressWait';

const ROOT = join(__dirname, '..', '..', 'dashboard', 'src');
const PANEL = readFileSync(join(ROOT, 'components', 'handsfree', 'MacPanel.tsx'), 'utf-8');
const I18N = readFileSync(join(ROOT, 'context', 'I18nContext.tsx'), 'utf-8');

describe('the pairing waits for the permanent address only when it can come back', () => {
  it('waits on a temporary address while the Mac retries', () => {
    // lease_budget too: every edge rate_limited maps to it, most clear in minutes, the Mac retries it.
    for (const reason of ['edge_unreachable', 'edge_full', 'clock_skew', 'lease_unreachable', 'edge_error', 'lease_budget'] as const) {
      expect(waitsForPermanent({ hasPermanent: true, mode: 'quick', reason }), reason).toBe(true);
    }
  });

  it('never waits for a reason no retry fixes today', () => {
    for (const reason of ['banned', 'client_too_old'] as const) {
      expect(isStuckReason(reason)).toBe(true);
      expect(waitsForPermanent({ hasPermanent: true, mode: 'quick', reason }), reason).toBe(false);
    }
  });

  it('never waits without a permanent address, on the permanent address, or with no reason', () => {
    expect(waitsForPermanent({ hasPermanent: false, mode: 'quick', reason: 'edge_unreachable' })).toBe(false);
    expect(waitsForPermanent({ hasPermanent: true, mode: 'lease', reason: null })).toBe(false);
    expect(waitsForPermanent({ hasPermanent: true, mode: 'quick', reason: null })).toBe(false);
  });

  it('every stuck reason has its line in both languages', () => {
    for (const key of Object.values(STUCK_LINES)) {
      expect(I18N.split(`'${key}':`).length - 1, key).toBe(2);
    }
  });
});

describe('the panel reads the registration of this very tap', () => {
  const pair = PANEL.slice(PANEL.indexOf('const pair = async () => {'), PANEL.indexOf('/** The pairing QR on the address'));

  it('counts a registration that just succeeded and the state read after it', () => {
    // telefon-handsfree-ayir D10 (Superseded row): registration runs inside `/pair`, so the gate
    // reads the address, mode and reason from that very answer.
    expect(pair).toMatch(/const hasPermanent = !!r\.value\.address\?\.hostname \|\| !!r\.value\.fixedHostname;/);
    expect(pair).toMatch(/const mode = r\.value\.phone\?\.mode \?\? null;/);
    expect(pair).toMatch(/waitsForPermanent\(\{ hasPermanent, mode, reason \}\)/);
    // The pre-tap render's registeredHost no longer decides.
    expect(pair).not.toMatch(/registeredHost\) && mode/);
  });

  it('a failed QR keeps the wait card; the run ending says so in one line', () => {
    const showQr = PANEL.slice(PANEL.indexOf('const showQr = async'), PANEL.indexOf('showQrRef.current = '));
    expect(showQr.indexOf('if (!q.ok)')).toBeLessThan(showQr.indexOf('setWaitPermanent(false)'));
    // "Ended" only on a fresh read taken now: the store may still hold the "off" from before the
    // tap's start (its refresh after an action is not awaited; it polls every 30 s while off).
    const effect = PANEL.slice(PANEL.indexOf('const waitRef = useRef(false);'), PANEL.indexOf('if (!status) return'));
    // A failed read (null, never the store's last value) decides nothing and asks again.
    // telefon-handsfree-ayir D10 (Superseded row, end review r1): the wait ends when the pairing
    // WINDOW closes, not when the link goes down (a paired phone keeps it up) or a run ends.
    expect(effect).toMatch(/void readMacStatusFresh\(\)\.then\(\(fresh\) => \{\n\s*if \(!live \|\| !waitRef\.current\) return;\n\s*if \(!fresh\) \{ retry = setTimeout\(decide, 3_000\); return; \}\n\s*if \(pairingWindowOpen\(fresh\.phone\)\) return;\n\s*setWaitPermanent\(false\);\n\s*setNotice\(t\('handsfree\.mac\.waitEnded'\)\);/);
    expect(effect).not.toMatch(/refreshMacStatus\(\)\.then/);
    expect(effect).toMatch(/return \(\) => \{ live = false; if \(retry\) clearTimeout\(retry\); \};/);
    expect(effect.match(/setNotice\(t\('handsfree\.mac\.waitEnded'\)\)/g)).toHaveLength(1);
  });

  // End review r1 (pairing-flow-outlives-pairing-window): the QR never outlives its window.
  it('a QR with none minted pairs again (a fresh window), never /qr; the window, not the link, holds the wait', () => {
    const showQr = PANEL.slice(PANEL.indexOf('const showQr = async'), PANEL.indexOf('showQrRef.current = '));
    expect(showQr).toContain("macAction<MacPairAnswer>('post', 'pair', {}, { owner: true })");
    expect(showQr).not.toMatch(/'post', 'qr'/);
    const effect = PANEL.slice(PANEL.indexOf('const waitRef = useRef(false);'), PANEL.indexOf('if (!status) return'));
    expect(effect).toMatch(/if \(windowOpen\) \{\n\s*if \(linkPhase === 'up' && linkMode === 'lease'\) void showQrRef\.current\?\.\(\);/);
    expect(PANEL).toMatch(/function pairingWindowOpen\(p: MacPhoneLinkStatus \| undefined\): boolean \{\n\s*return p\?\.pairing \?\? \(p\?\.phase \?\? 'off'\) !== 'off';/);
    // The temporary choice shows its own minted QR whatever the gate says.
    expect(PANEL).toMatch(/data-testid="hf-mac-pair-temporary"[^\n]*onClick=\{\(\) => void showQr\(\)\}/);
  });

  it('no line says writing on the Mac closes hands-free', () => {
    expect(PANEL).not.toMatch(/closesPairing|autoCloses/);
    expect(I18N).not.toMatch(/handsfree\.mac\.closes/);
  });
});
