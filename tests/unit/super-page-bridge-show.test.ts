/**
 * A board comments send leaves the dock where it is (task tahta-yorum-ajana C6): `{show:false}`
 * reaches the answerer on a page send, a member send and across the own-window relay; every
 * other call is unchanged. And the connection stamp (`connectedSince`) the 8 s rule reads.
 * Fictional names throughout.
 */
import { afterEach, describe, expect, it } from 'vitest';
import {
  SUPER_PAGE_MEMBER_EVENT, SUPER_PAGE_SEND_EVENT, hideOf, publishSuperPresence, readSuperPresence,
  sendFromPage, sendFromPageAwait, sendToMemberFromPage, type SuperPageMemberDetail, type SuperPageSendDetail,
} from '../../dashboard/src/lib/superPageBridge.js';
import { hostSuperRelay, joinSuperRelay } from '../../dashboard/src/lib/superWindowRelay.js';

const wait = (ms = 30) => new Promise((r) => setTimeout(r, ms));
const ON = { on: true, connected: true, busy: false, mark: null, dockOpen: true, children: [] };
const stops: (() => void)[] = [];
afterEach(() => { while (stops.length) stops.pop()!(); });

function superBus(seen: SuperPageSendDetail[]) {
  const bus = new EventTarget();
  bus.addEventListener(SUPER_PAGE_SEND_EVENT, (e) => {
    const d = (e as CustomEvent<SuperPageSendDetail>).detail;
    seen.push({ ...d });
    d.accepted = true;
  });
  return bus;
}

describe('show:false on page sends', () => {
  it('hideOf honours only a boolean false', () => {
    expect(hideOf({ show: false })).toEqual({ show: false });
    expect(hideOf({ show: true })).toEqual({});
    expect(hideOf(undefined)).toEqual({});
    expect(hideOf(null)).toEqual({});
    expect(hideOf({ show: 0 as unknown as boolean })).toEqual({});
    expect(hideOf({ show: 'false' as unknown as boolean })).toEqual({});
  });

  it('reaches the Super answerer; the default detail carries no show key', async () => {
    const seen: SuperPageSendDetail[] = [];
    const bus = superBus(seen);
    expect(sendFromPage(bus, 'a', { show: false })).toEqual({ accepted: true });
    expect(await sendFromPageAwait(bus, 'b', { show: false })).toEqual({ accepted: true });
    sendFromPage(bus, 'c');
    expect(seen[0].show).toBe(false);
    expect(seen[1].show).toBe(false);
    expect('show' in seen[2]).toBe(false);
  });

  it('reaches a member answerer', async () => {
    const bus = new EventTarget();
    const seen: SuperPageMemberDetail[] = [];
    bus.addEventListener(SUPER_PAGE_MEMBER_EVENT, (e) => {
      const d = (e as CustomEvent<SuperPageMemberDetail>).detail;
      seen.push(d);
      d.taken = true;
      d.settle({ accepted: true });
    });
    expect((await sendToMemberFromPage(bus, 'doc', 'x', { show: false })).accepted).toBe(true);
    await sendToMemberFromPage(bus, 'doc', 'y');
    expect(seen[0].show).toBe(false);
    expect('show' in seen[1]).toBe(false);
  });

  it('crosses the own-window relay', async () => {
    const seen: SuperPageSendDetail[] = [];
    const main = superBus(seen);
    publishSuperPresence(main, ON);
    stops.push(hostSuperRelay(main, 'lumen-show'));
    const win = new EventTarget();
    stops.push(joinSuperRelay(win, 'lumen-show'));
    await wait();
    expect(await sendFromPageAwait(win, 'yorumlar', { show: false })).toEqual({ accepted: true });
    expect(await sendFromPageAwait(win, 'normal')).toEqual({ accepted: true });
    expect(seen.map((d) => [d.text, d.show])).toEqual([['yorumlar', false], ['normal', undefined]]);
  });
});

describe('connectedSince', () => {
  it('is stamped on the connect edge, kept while connected, null while not (main and members)', () => {
    const bus = new EventTarget();
    const m = (connected: boolean) => ({ doc: { connected, busy: false, children: [] } });
    publishSuperPresence(bus, { ...ON, connected: false, members: m(false) }, 100);
    expect(readSuperPresence(bus)?.connectedSince).toBeNull();
    expect(readSuperPresence(bus)?.members?.doc.connectedSince).toBeNull();
    publishSuperPresence(bus, { ...ON, members: m(true) }, 200);
    expect(readSuperPresence(bus)?.connectedSince).toBe(200);
    expect(readSuperPresence(bus)?.members?.doc.connectedSince).toBe(200);
    publishSuperPresence(bus, { ...ON, busy: true, members: m(true) }, 900);
    expect(readSuperPresence(bus)?.connectedSince).toBe(200);
    expect(readSuperPresence(bus)?.members?.doc.connectedSince).toBe(200);
    publishSuperPresence(bus, { ...ON, connected: false, members: m(false) }, 1000);
    expect(readSuperPresence(bus)?.connectedSince).toBeNull();
    publishSuperPresence(bus, { ...ON, members: m(true) }, 1500);
    expect(readSuperPresence(bus)?.connectedSince).toBe(1500);
  });

  it('the relay does not carry the host stamp: the window stamps its own', async () => {
    const main = superBus([]);
    publishSuperPresence(main, ON, 5);
    stops.push(hostSuperRelay(main, 'lumen-stamp'));
    const win = new EventTarget();
    stops.push(joinSuperRelay(win, 'lumen-stamp'));
    await wait();
    const p = readSuperPresence(win);
    expect(p?.connected).toBe(true);
    expect(p?.connectedSince).not.toBe(5);
    expect(typeof p?.connectedSince).toBe('number');
  });
});
