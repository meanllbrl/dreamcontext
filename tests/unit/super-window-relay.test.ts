/**
 * A whiteboard in its own window asks the main window's Super through a BroadcastChannel
 * (dashboard/src/lib/superWindowRelay.ts, owner 29 Nov): the window mirrors the Super's presence,
 * its send reaches exactly ONE host and counts as sent only when that host's Super took it, a host
 * that dies without a word is let go for the next one, and another project's window never hears it.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { SUPER_PAGE_SEND_EVENT, publishSuperPresence, readSuperPresence, sendFromPage, sendFromPageAwait, type SuperPageSendDetail } from '../../dashboard/src/lib/superPageBridge.js';
import { hostSuperRelay, joinSuperRelay } from '../../dashboard/src/lib/superWindowRelay.js';

const wait = (ms = 30) => new Promise((r) => setTimeout(r, ms));
const ON = { on: true, connected: true, busy: false, mark: null, dockOpen: true, children: [] };

const stops: (() => void)[] = [];
afterEach(() => { while (stops.length) stops.pop()!(); });

/** A main window's bus whose Super records what it was handed (or refuses it as closed). */
function mainBus(got: string[], refuse = false) {
  const bus = new EventTarget();
  bus.addEventListener(SUPER_PAGE_SEND_EVENT, (e) => {
    const d = (e as CustomEvent<SuperPageSendDetail>).detail;
    if (refuse) { d.reason = 'closed'; return; }
    got.push(d.text);
    d.accepted = true;
  });
  return bus;
}

describe('the board window relay to the Super', () => {
  it('mirrors presence (no dock in the window) and a send reaches one host, answered', async () => {
    const gotA: string[] = []; const gotB: string[] = [];
    const a = mainBus(gotA); const b = mainBus(gotB);
    publishSuperPresence(a, ON);
    publishSuperPresence(b, ON);
    stops.push(hostSuperRelay(a, 'lumen'), hostSuperRelay(b, 'lumen'));
    const win = new EventTarget();
    stops.push(joinSuperRelay(win, 'lumen'));
    await wait();
    expect(readSuperPresence(win)).toMatchObject({ on: true, connected: true, dockOpen: false });
    expect(await sendFromPageAwait(win, 'tahtaya başlık ekle')).toEqual({ accepted: true });
    expect([...gotA, ...gotB]).toEqual(['tahtaya başlık ekle']);
  });

  it('gives the words back when the host refuses or never answers', async () => {
    const a = mainBus([], true);
    publishSuperPresence(a, ON);
    stops.push(hostSuperRelay(a, 'lumen'));
    const win = new EventTarget();
    stops.push(joinSuperRelay(win, 'lumen', { ackMs: 150 }));
    await wait();
    expect(await sendFromPageAwait(win, 'x')).toEqual({ accepted: false, reason: 'closed' });
    // The sync path never claims a relayed send it cannot confirm.
    expect(sendFromPage(win, 'y').accepted).toBe(false);
  });

  it('lets a host that died without a word go, and takes the next one on', async () => {
    const ghost = new BroadcastChannel('dreamcontext-super-relay');
    const win = new EventTarget();
    stops.push(joinSuperRelay(win, 'lumen', { staleMs: 120, ackMs: 150 }));
    ghost.postMessage({ t: 'presence', vault: 'lumen', host: 'ghost', presence: { ...ON, dockOpen: false } });
    await wait();
    expect(readSuperPresence(win)?.on).toBe(true);
    ghost.close(); // a reload: no "off", no more beats
    await wait(250);
    expect(readSuperPresence(win)).toBeNull();
    const got: string[] = [];
    const fresh = mainBus(got);
    publishSuperPresence(fresh, ON);
    stops.push(hostSuperRelay(fresh, 'lumen'));
    await wait();
    expect(await sendFromPageAwait(win, 'yeni ana pencere')).toEqual({ accepted: true });
    expect(got).toEqual(['yeni ana pencere']);
  });

  it('refuses while the Super is off or connecting, and ignores other projects', async () => {
    const got: string[] = [];
    const a = mainBus(got);
    stops.push(hostSuperRelay(a, 'other'));
    const win = new EventTarget();
    stops.push(joinSuperRelay(win, 'lumen'));
    publishSuperPresence(a, ON);
    await wait();
    expect(readSuperPresence(win)).toBeNull();
    expect(await sendFromPageAwait(win, 'x')).toEqual({ accepted: false, reason: 'off' });

    const c = mainBus(got);
    stops.push(hostSuperRelay(c, 'lumen'));
    publishSuperPresence(c, { ...ON, connected: false });
    await wait();
    expect(await sendFromPageAwait(win, 'y')).toEqual({ accepted: false, reason: 'connecting' });
    publishSuperPresence(c, { ...ON, on: false });
    await wait();
    expect(readSuperPresence(win)).toBeNull();
    expect(got).toEqual([]);
  });
});
