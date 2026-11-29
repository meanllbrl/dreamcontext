/**
 * A whiteboard in its own window asks the main window's Super through a BroadcastChannel
 * (dashboard/src/lib/superWindowRelay.ts, owner 29 Nov): the window mirrors the Super's presence,
 * its send is accepted only while the Super is on and connected, it reaches exactly ONE host, and
 * another project's window never hears it.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { SUPER_PAGE_SEND_EVENT, publishSuperPresence, readSuperPresence, sendFromPage, type SuperPageSendDetail } from '../../dashboard/src/lib/superPageBridge.js';
import { hostSuperRelay, joinSuperRelay } from '../../dashboard/src/lib/superWindowRelay.js';

const tick = () => new Promise((r) => setTimeout(r, 30));
const ON = { on: true, connected: true, busy: false, mark: null, dockOpen: true, children: [] };

const stops: (() => void)[] = [];
afterEach(() => { while (stops.length) stops.pop()!(); });

/** A main window's bus whose Super records what it was handed. */
function mainBus(got: string[]) {
  const bus = new EventTarget();
  bus.addEventListener(SUPER_PAGE_SEND_EVENT, (e) => {
    const d = (e as CustomEvent<SuperPageSendDetail>).detail;
    got.push(d.text);
    d.accepted = true;
  });
  return bus;
}

describe('the board window relay to the Super', () => {
  it('mirrors presence (no dock in the window) and forwards a send to one host', async () => {
    const gotA: string[] = []; const gotB: string[] = [];
    const a = mainBus(gotA); const b = mainBus(gotB);
    publishSuperPresence(a, ON);
    publishSuperPresence(b, ON);
    stops.push(hostSuperRelay(a, 'lumen'), hostSuperRelay(b, 'lumen'));
    const win = new EventTarget();
    stops.push(joinSuperRelay(win, 'lumen'));
    await tick();
    expect(readSuperPresence(win)).toMatchObject({ on: true, connected: true, dockOpen: false });
    expect(sendFromPage(win, 'tahtaya başlık ekle')).toEqual({ accepted: true });
    await tick();
    expect(gotA.length + gotB.length).toBe(1);
    expect([...gotA, ...gotB]).toEqual(['tahtaya başlık ekle']);
  });

  it('refuses while the Super is off or connecting, and ignores other projects', async () => {
    const got: string[] = [];
    const a = mainBus(got);
    stops.push(hostSuperRelay(a, 'other'));
    const win = new EventTarget();
    stops.push(joinSuperRelay(win, 'lumen'));
    publishSuperPresence(a, ON);
    await tick();
    expect(readSuperPresence(win)).toBeNull();
    expect(sendFromPage(win, 'x')).toEqual({ accepted: false, reason: 'off' });

    const c = mainBus(got);
    stops.push(hostSuperRelay(c, 'lumen'));
    publishSuperPresence(c, { ...ON, connected: false });
    await tick();
    expect(sendFromPage(win, 'y')).toEqual({ accepted: false, reason: 'connecting' });
    publishSuperPresence(c, { ...ON, on: false });
    await tick();
    expect(readSuperPresence(win)).toBeNull();
    expect(got).toEqual([]);
  });
});
