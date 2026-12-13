// app-sabit-pwa C3 (the App host store) and C2/W-D3 (desiredAppHosts): keys minted once, nothing
// plain at rest, revocation deletes the row, the size guard and its store_full, two live tickets per
// chain, and the host set: hands-free is not an input, a stopped App leaves unless its widget is on,
// the cut order is shares, widgets, then owner Apps by latest activity.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  APP_KEY_RE, AppHostStore, AppHostStoreError, checkShareVerifier, desiredAppHosts, deviceLabel, hostCapReached,
  shareVerifier, OWNER_OPEN_TTL_MS, GUEST_INSTALL_TTL_MS, type AppHostRecord, type DesiredAppHostsInput,
} from '../../src/server/shares/app-hosts.js';

let home: string;
let now: number;
let changes: string[];
let store: AppHostStore;
const mk = (cap?: number) => new AppHostStore({ home: () => home, now: () => now, onChange: (k) => changes.push(k), sessionCap: cap });

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'dc-apphosts-'));
  now = Date.UTC(2026, 11, 3, 12, 0, 0);
  changes = [];
  store = mk();
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const dir = () => join(home, '.dreamcontext', 'handsfree-mac', 'app-hosts');

describe('C3 store', () => {
  it('mints one key per App, kept across a reload, 0700/0600, and every write emits a change', () => {
    const k = store.ensureKey('apphash1');
    expect(k).toMatch(APP_KEY_RE);
    expect(store.ensureKey('apphash1')).toBe(k);
    expect(mk().ensureKey('apphash1')).toBe(k);
    expect(store.ensureKey('apphash2')).not.toBe(k);
    expect(statSync(dir()).mode & 0o777).toBe(0o700);
    expect(statSync(join(dir(), `${k}.json`)).mode & 0o777).toBe(0o600);
    expect(changes).toContain(k);
    expect(store.read(k)?.cookiePrefix).toMatch(/^[a-z2-7]{10}\.$/);
  });

  it('keeps only hashes of sessions and tickets and an scrypt verifier, never the plain values', async () => {
    const k = store.ensureKey('h');
    store.openShare(k, { access: 'edit', ai: false });
    store.updateShare(k, { passwordVerifier: await shareVerifier('a long secret pw') });
    const { value, session } = store.mintSession(k, { kind: 'guest', label: 'iPhone · ilk 3 Ara' });
    const t = store.mintTicket(k, { chain: session.chain, kind: 'guest', purpose: 'install' });
    const text = readFileSync(join(dir(), `${k}.json`), 'utf8');
    expect(text).not.toContain(value);
    expect(text).not.toContain(t);
    expect(text).not.toContain('a long secret pw');
    const v = store.read(k)!.share!.passwordVerifier!;
    expect(await checkShareVerifier('a long secret pw', v)).toBe(true);
    expect(await checkShareVerifier('A LONG SECRET PW', v)).toBe(false);
    expect(store.findSession(k, value)?.idSha256).toBe(session.idSha256);
  });

  it('refuses a symlinked store folder (reads nothing, writes throw)', () => {
    const elsewhere = mkdtempSync(join(tmpdir(), 'dc-apphosts-x-'));
    mkdirSync(join(home, '.dreamcontext', 'handsfree-mac'), { recursive: true, mode: 0o700 });
    symlinkSync(elsewhere, dir());
    const s = mk();
    expect(s.list()).toEqual([]);
    expect(() => s.ensureKey('h')).toThrow(AppHostStoreError);
    expect(existsSync(join(elsewhere, 'x'))).toBe(false);
    rmSync(elsewhere, { recursive: true, force: true });
  });

  it('ignores a file whose content is off', () => {
    const k = store.ensureKey('h');
    const p = join(dir(), `${k}.json`);
    const rec = JSON.parse(readFileSync(p, 'utf8')) as AppHostRecord;
    rmSync(p);
    mkdirSync(dir(), { recursive: true });
    writeFileSync(p, JSON.stringify({ ...rec, sessions: [{ idSha256: 'nope' }] }), { mode: 0o600 });
    expect(mk().read(k)).toBeNull();
  });

  it('revoke deletes the row: Çıkar takes the chain\'s sessions and tickets, a device revoke its owner rows', () => {
    const k = store.ensureKey('h');
    const g = store.mintSession(k, { kind: 'guest', label: 'x' });
    store.mintTicket(k, { chain: g.session.chain, kind: 'guest', purpose: 'install' });
    const o = store.mintSession(k, { kind: 'owner', deviceId: 'dev1', label: 'y' });
    expect(store.revokeChain(k, g.session.chain)).toBe(true);
    expect(store.read(k)!.sessions.map((s) => s.chain)).toEqual([o.session.chain]);
    expect(store.read(k)!.tickets).toEqual([]);
    expect(store.revokeDevice('dev1')).toEqual([k]);
    expect(store.read(k)!.sessions).toEqual([]);
    expect(store.findSession(k, o.value)).toBeNull();
  });

  it('renew: a new token, guests and their tickets gone, the owner stays; close keeps everything', () => {
    const k = store.ensureKey('h');
    const tok = store.openShare(k, { access: 'edit', ai: false }).share!.token;
    const g = store.mintSession(k, { kind: 'guest', label: 'x' });
    const o = store.mintSession(k, { kind: 'owner', deviceId: 'd', label: 'y' });
    store.closeShare(k);
    expect(store.read(k)!.share!.open).toBe(false);
    expect(store.findSession(k, g.value)).not.toBeNull();
    expect(store.openShare(k, { access: 'edit', ai: false }).share!.token).toBe(tok);
    const after = store.renew(k);
    expect(after.share!.token).not.toBe(tok);
    expect(store.findSession(k, g.value)).toBeNull();
    expect(store.findSession(k, o.value)).not.toBeNull();
  });

  it('a third install ticket on one chain drops the oldest; the second stays usable; a ticket is single use', () => {
    const k = store.ensureKey('h');
    const g = store.mintSession(k, { kind: 'guest', label: 'x' });
    const t1 = store.mintTicket(k, { chain: g.session.chain, kind: 'guest', purpose: 'install' });
    now += 1;
    const t2 = store.mintTicket(k, { chain: g.session.chain, kind: 'guest', purpose: 'install' });
    now += 1;
    const t3 = store.mintTicket(k, { chain: g.session.chain, kind: 'guest', purpose: 'install' });
    expect(store.peekTicket(k, t1)).toBeNull();
    expect(store.consumeTicket(k, t2)?.chain).toBe(g.session.chain);
    expect(store.consumeTicket(k, t2)).toBeNull();
    now += GUEST_INSTALL_TTL_MS + 1;
    expect(store.consumeTicket(k, t3)).toBeNull();
  });

  it('owner-open rides the device\'s chain and lives 10 minutes', () => {
    const k = store.ensureKey('h');
    const o = store.mintSession(k, { kind: 'owner', deviceId: 'd', label: 'y' });
    const t = store.mintOwnerOpen(k, 'd');
    const tk = store.peekTicket(k, t)!;
    expect(tk.chain).toBe(o.session.chain);
    expect(tk.purpose).toBe('owner-open');
    expect(tk.expiresAt - tk.createdAt).toBe(OWNER_OPEN_TTL_MS);
    expect(() => store.mintTicket(k, { chain: o.session.chain, kind: 'owner', purpose: 'install' })).toThrow(AppHostStoreError);
  });

  it('size guard: never-returned guests go first, owner and recent sessions never; nothing left: store_full', () => {
    const s = mk(3);
    const k = s.ensureKey('h');
    const old = s.mintSession(k, { kind: 'guest', label: 'a' });
    now += 1;
    const returned = s.mintSession(k, { kind: 'guest', label: 'b' });
    now += 1;
    s.touchSession(k, returned.session.idSha256);
    const owner = s.mintSession(k, { kind: 'owner', deviceId: 'd', label: 'c' });
    now += 8 * 24 * 60 * 60_000;
    s.mintSession(k, { kind: 'guest', label: 'd' });
    expect(s.findSession(k, old.value)).toBeNull();
    expect(s.findSession(k, returned.value)).not.toBeNull();
    s.mintSession(k, { kind: 'guest', label: 'e' });
    expect(s.findSession(k, returned.value)).toBeNull();
    expect(s.findSession(k, owner.value)).not.toBeNull();
    expect(() => s.mintSession(k, { kind: 'guest', label: 'f' })).toThrow(expect.objectContaining({ code: 'store_full' }));
  });

  it('lists only guest chains that came back, with "ana ekranda" once installed', () => {
    const k = store.ensureKey('h');
    const bot = store.mintSession(k, { kind: 'guest', label: 'Cihaz · ilk 3 Ara' });
    const g = store.mintSession(k, { kind: 'guest', label: 'iPhone · ilk 3 Ara' });
    now += 1000;
    store.touchSession(k, g.session.idSha256);
    store.mintSession(k, { kind: 'guest', chain: g.session.chain, label: g.session.label, installed: true });
    const list = store.guests(k);
    expect(list).toEqual([{ chain: g.session.chain, label: 'iPhone · ilk 3 Ara · ana ekranda', lastSeen: now }]);
    expect(JSON.stringify(list)).not.toContain(bot.session.chain);
    expect(JSON.stringify(list)).not.toContain(g.session.idSha256);
  });

  it('labels a device by kind and first-seen date', () => {
    const at = new Date(2026, 11, 3, 12).getTime();
    expect(deviceLabel('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile', at)).toBe('iPhone · ilk 3 Ara');
    expect(deviceLabel('Mozilla/5.0 (Linux; Android 14) Mobile', at)).toBe('Android · ilk 3 Ara');
  });

  it('remove deletes the store file', () => {
    const k = store.ensureKey('h');
    expect(store.remove('h')).toBe(k);
    expect(existsSync(join(dir(), `${k}.json`))).toBe(false);
    expect(store.byHash('h')).toBeNull();
  });
});

describe('desiredAppHosts (C2 + W-D3)', () => {
  const base = (): DesiredAppHostsInput => ({
    records: [], stopped: new Set(), exposed: new Set(), widgetOn: new Set(), keptDevices: new Set(), now, cap: 10,
  });

  it('hands-free off still yields owner Apps (exposed, live owner session on a kept device)', () => {
    const k = store.ensureKey('own');
    store.mintSession(k, { kind: 'owner', deviceId: 'd', label: 'x' });
    const input = { ...base(), records: store.list(), exposed: new Set(['own']), keptDevices: new Set(['d']) };
    expect(desiredAppHosts(input).keys).toEqual([k]);
    expect(desiredAppHosts({ ...input, keptDevices: new Set() }).keys).toEqual([]);
    expect(desiredAppHosts({ ...input, exposed: new Set() }).keys).toEqual([]);
  });

  it('an owner-open ticket alone puts the App in the set', () => {
    const k = store.ensureKey('own');
    store.mintOwnerOpen(k, 'd');
    expect(desiredAppHosts({ ...base(), records: store.list(), exposed: new Set(['own']), keptDevices: new Set(['d']) }).keys).toEqual([k]);
  });

  it('a stopped App leaves the set even with a share open; a stopped widget App stays', () => {
    const a = store.ensureKey('shared');
    store.openShare(a, { access: 'edit', ai: false });
    const w = store.ensureKey('widget');
    const input = { ...base(), records: store.list(), stopped: new Set(['shared', 'widget']), widgetOn: new Set(['widget']) };
    const out = desiredAppHosts(input);
    expect(out.keys).toEqual([w]);
    expect(out.reasons[w]).toBe('widget');
    expect(desiredAppHosts({ ...input, widgetOn: new Set() }).keys).toEqual([]);
  });

  it('cuts at the cap in order: open shares, widgets, owner Apps by latest activity', () => {
    const recs: string[] = [];
    for (const h of ['s1', 's2', 'w1', 'o-old', 'o-new']) recs.push(store.ensureKey(h));
    store.openShare(recs[0], { access: 'edit', ai: false });
    store.openShare(recs[1], { access: 'view', ai: false });
    store.mintSession(recs[3], { kind: 'owner', deviceId: 'd', label: 'x' });
    now += 1000;
    store.mintSession(recs[4], { kind: 'owner', deviceId: 'd', label: 'x' });
    const input = {
      ...base(), records: store.list(), widgetOn: new Set(['w1']), exposed: new Set(['o-old', 'o-new']), keptDevices: new Set(['d']), cap: 4,
    };
    const out = desiredAppHosts(input);
    const shares = [recs[0], recs[1]].sort();
    expect(out.keys).toEqual([...shares, recs[2], recs[4]]);
    expect(out.cut).toEqual([recs[3]]);
    expect(hostCapReached({ ...input, cap: 2 }, 'w1')).toBe(true);
    // Open shares AND widgets of the other Apps fill the cap (app-adres-sicaklik C4): s2 + w1 = 2.
    expect(hostCapReached({ ...input, cap: 2 }, 's1')).toBe(true);
    expect(hostCapReached({ ...input, cap: 3 }, 's1')).toBe(false);
  });

  it('keeps stored Apps of exposed projects warm while a kept phone exists, after owner Apps, never past the cap', () => {
    const own = store.ensureKey('own');
    store.mintSession(own, { kind: 'owner', deviceId: 'd', label: 'x' });
    const b = store.ensureKey('warm-b');
    const a = store.ensureKey('warm-a');
    store.ensureKey('hidden');
    store.ensureKey('halted');
    const input = {
      ...base(), records: store.list(), exposed: new Set(['own', 'warm-a', 'warm-b', 'halted']),
      stopped: new Set(['halted']), keptDevices: new Set(['d']),
    };
    const out = desiredAppHosts(input);
    expect(out.keys).toEqual([own, ...[a, b].sort()]);
    expect(out.reasons[a]).toBe('warm');
    expect(out.reasons[own]).toBe('owner');
    expect(desiredAppHosts({ ...input, cap: 2 }).cut).toEqual([[a, b].sort()[1]]);
    // No kept phone: nothing to keep warm for.
    expect(desiredAppHosts({ ...input, keptDevices: new Set() }).keys).toEqual([]);
  });
});
