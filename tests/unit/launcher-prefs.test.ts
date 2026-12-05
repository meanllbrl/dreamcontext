/**
 * `~/.dreamcontext/launcher-ui.json` (task codex-tarzi-yeni-kabuk W1, D1): the new shell's switch
 * and window layout. The POST is a MERGE of the keys sent (each strictly coerced), so a caller
 * that sends `{view}` never pins `shell`; a corrupt file is kept as `.bad` and repaired; writes
 * from two windows at once both land. The phone listener's GET carries no project names.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Readable } from 'node:stream';
import {
  DRAWER_WIDTH_MAX, DRAWER_WIDTH_MIN, MAX_LAYOUT_PROJECTS, TEAM_LIST_WIDTH_MAX, TEAM_LIST_WIDTH_MIN, coerceLauncherUiPartial, handleLauncherUiGet, handleLauncherUiSet, mergeServedOrder,
} from '../../src/server/routes/launcher.js';
import * as client from '../../dashboard/src/lib/launcherPrefs.js';
import * as teamModel from '../../dashboard/src/components/aiteam/teamWindowModel.js';
import { markPhoneSocket, setMacExposedVaults } from '../../src/server/phone-origin.js';

let home = '';
const realHome = process.env.HOME;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'dc-launcher-ui-'));
  process.env.HOME = home;
});
afterEach(() => {
  process.env.HOME = realHome;
  rmSync(home, { recursive: true, force: true });
});

const file = () => join(home, '.dreamcontext', 'launcher-ui.json');

function res() {
  const out = { status: 0, body: null as any };
  return {
    out,
    res: {
      writeHead(code: number) { out.status = code; },
      setHeader() {},
      end(data: string) { try { out.body = JSON.parse(data); } catch { out.body = data; } },
    } as any,
  };
}

async function post(body: unknown, socket: object = {}) {
  const req: any = Readable.from([Buffer.from(JSON.stringify(body))]);
  req.headers = { 'content-type': 'application/json', host: '127.0.0.1' };
  req.method = 'POST';
  req.url = '/api/launcher/ui-settings';
  req.socket = socket;
  const r = res();
  await handleLauncherUiSet(req, r.res, {}, null);
  return r.out;
}

async function get(socket: object = {}) {
  const r = res();
  await handleLauncherUiGet({ headers: {}, url: '/api/launcher/ui-settings', socket } as any, r.res, {}, null);
  return r.out;
}

describe('launcher-ui.json', () => {
  it('defaults: list view, no shell stored (the dashboard reads that as classic)', async () => {
    expect((await get()).body).toEqual({ view: 'list' });
  });

  it('merges: sending view alone keeps shell, and nothing is written as a default', async () => {
    await post({ shell: 'new' });
    await post({ view: 'space' });
    expect(JSON.parse(readFileSync(file(), 'utf-8'))).toEqual({ shell: 'new', view: 'space' });
    await post({ lastVault: 'acme' });
    expect(JSON.parse(readFileSync(file(), 'utf-8'))).toEqual({ shell: 'new', view: 'space', lastVault: 'acme' });
  });

  it('coerces strictly: bad values are dropped, never defaulted; names are never path-shaped', () => {
    expect(coerceLauncherUiPartial({ shell: 'NEW', view: 'grid', drawerOpen: 'yes' })).toEqual({});
    expect(coerceLauncherUiPartial({ lastVault: '../etc', projectOrder: ['acme', 'a.b', 'x/y', 'acme', 3, 'globex'] }))
      .toEqual({ projectOrder: ['acme', 'globex'] });
    expect(coerceLauncherUiPartial({ lastVault: null })).toEqual({ lastVault: null });
    expect(coerceLauncherUiPartial({ drawerWidth: 9999 }).drawerWidth).toBe(DRAWER_WIDTH_MAX);
    expect(coerceLauncherUiPartial({ drawerWidth: 1 }).drawerWidth).toBe(DRAWER_WIDTH_MIN);
    expect(coerceLauncherUiPartial({ teamListWidth: 9999 }).teamListWidth).toBe(TEAM_LIST_WIDTH_MAX);
    expect(coerceLauncherUiPartial({ teamListWidth: 0 }).teamListWidth).toBe(TEAM_LIST_WIDTH_MIN);
    expect(coerceLauncherUiPartial({ teamListWidth: 300.4 }).teamListWidth).toBe(300);
    expect(coerceLauncherUiPartial({ teamListWidth: "300" })).toEqual({});
    expect(coerceLauncherUiPartial({ teamHideTeammates: ['acme', '../x', '__global__', 'acme'] }).teamHideTeammates).toEqual(['acme', '__global__']);
    expect(coerceLauncherUiPartial({ teamHideTeammates: [] }).teamHideTeammates).toEqual([]);
    const many = Array.from({ length: 500 }, (_, i) => `p${i}`);
    expect(coerceLauncherUiPartial({ drawerExpanded: many }).drawerExpanded).toHaveLength(MAX_LAYOUT_PROJECTS);
    expect(coerceLauncherUiPartial({ evil: 1, __proto__: { x: 1 } } as never)).toEqual({});
  });

  it('a corrupt file is kept as .bad and repaired by the next write', async () => {
    mkdirSync(join(home, '.dreamcontext'), { recursive: true });
    writeFileSync(file(), '{ not json');
    expect((await get()).body).toEqual({ view: 'list' });
    await post({ shell: 'new' });
    expect(readFileSync(`${file()}.bad`, 'utf-8')).toBe('{ not json');
    expect(JSON.parse(readFileSync(file(), 'utf-8'))).toEqual({ shell: 'new' });
  });

  it('two windows writing different keys at once: both land', async () => {
    await Promise.all([post({ shell: 'new' }), post({ lastVault: 'acme' }), post({ drawerOpen: false }), post({ view: 'space' })]);
    expect(JSON.parse(readFileSync(file(), 'utf-8'))).toEqual({ shell: 'new', lastVault: 'acme', drawerOpen: false, view: 'space' });
    expect(existsSync(`${file()}.bad`)).toBe(false);
  });

  it('a non-object body is refused', async () => {
    expect((await post([1, 2])).status).toBe(400);
  });

  it('the phone listener reads only view and shell, never a project name', async () => {
    await post({ shell: 'new', lastVault: 'acme', projectOrder: ['acme', 'globex'], drawerExpanded: ['acme'] });
    const socket = {};
    markPhoneSocket(socket);
    const body = (await get(socket)).body;
    expect(body).toEqual({ view: 'list', shell: 'new' });
    expect(JSON.stringify(body)).not.toMatch(/acme|globex/);
    expect((await get()).body.lastVault).toBe('acme');
  });

  it('a phone reads and writes the order of the projects it is served, and nothing else moves', async () => {
    await post({ projectOrder: ['secret', 'acme', 'other', 'beta'], drawerExpanded: ['secret'] });
    setMacExposedVaults(['acme', 'beta']);
    try {
      const socket = {};
      markPhoneSocket(socket);
      const read = (await get(socket)).body;
      expect(read.projectOrder).toEqual(['acme', 'beta']);
      expect(JSON.stringify(read)).not.toMatch(/secret|other/);
      // The phone's drag: beta before acme. The served slots swap; secret and other keep theirs.
      const wrote = await post({ projectOrder: ['beta', 'acme', 'secret'] }, socket);
      expect(wrote.status).toBe(200);
      expect(JSON.stringify(wrote.body)).not.toMatch(/secret|other/);
      expect(wrote.body.projectOrder).toEqual(['beta', 'acme']);
      expect(JSON.parse(readFileSync(file(), 'utf-8')).projectOrder).toEqual(['secret', 'beta', 'other', 'acme']);
      // A phone never replaces the Mac's other lists of project names.
      await post({ hiddenProjects: ['acme'], drawerExpanded: [], lastVault: 'acme', theme: 'dark' }, socket);
      const kept = JSON.parse(readFileSync(file(), 'utf-8'));
      expect(kept.drawerExpanded).toEqual(['secret']);
      expect(kept.hiddenProjects).toBeUndefined();
      expect(kept.lastVault).toBeUndefined();
      expect(kept.theme).toBe('dark');
      // The Mac's own window still writes the whole order.
      await post({ projectOrder: ['acme', 'beta', 'other', 'secret'] });
      expect((await get()).body.projectOrder).toEqual(['acme', 'beta', 'other', 'secret']);
    } finally {
      setMacExposedVaults([]);
    }
  });

  it('mergeServedOrder: new served names append, unsent served names keep their order', () => {
    expect(mergeServedOrder(['x', 'a', 'y', 'b'], ['b', 'a'], ['a', 'b'])).toEqual(['x', 'b', 'y', 'a']);
    expect(mergeServedOrder(['x', 'a'], ['c', 'a'], ['a', 'c'])).toEqual(['x', 'c', 'a']);
    expect(mergeServedOrder(['a', 'b', 'c'], ['c'], ['a', 'b', 'c'])).toEqual(['c', 'a', 'b']);
    expect(mergeServedOrder(['a', 'b'], ['zz', 'b'], ['a', 'b'])).toEqual(['b', 'a']);
  });

  it('the dashboard mirrors the server limits (drift)', () => {
    expect(client.MAX_LAYOUT_PROJECTS).toBe(MAX_LAYOUT_PROJECTS);
    expect(client.DRAWER_WIDTH_MIN).toBe(DRAWER_WIDTH_MIN);
    expect(client.DRAWER_WIDTH_MAX).toBe(DRAWER_WIDTH_MAX);
    // The Team list: photos only up to its widest (uye-listesi-daralt).
    expect(teamModel.TEAM_LIST_COMPACT_W).toBe(TEAM_LIST_WIDTH_MIN);
    expect(teamModel.TEAM_LIST_MAX).toBe(TEAM_LIST_WIDTH_MAX);
  });
});

describe('the sidebar width default (tek-kenar D8d)', () => {
  it('a sidebar nobody sized opens at 232 px, inside the allowed range', () => {
    expect(client.DRAWER_WIDTH_DEFAULT).toBe(232);
    expect(client.DRAWER_WIDTH_DEFAULT).toBeGreaterThanOrEqual(client.DRAWER_WIDTH_MIN);
    expect(client.DRAWER_WIDTH_DEFAULT).toBeLessThanOrEqual(client.DRAWER_WIDTH_MAX);
    expect(client.drawerWidthOf(null)).toBe(232);
    expect(client.drawerWidthOf(undefined)).toBe(232);
  });
  it('a width the owner dragged is his and is kept', () => {
    expect(client.drawerWidthOf(340)).toBe(340);
    expect(client.drawerWidthOf(client.DRAWER_WIDTH_MAX)).toBe(client.DRAWER_WIDTH_MAX);
  });
  it('the window reads its width through drawerWidthOf, with no other fallback', () => {
    const chrome = readFileSync(join(__dirname, '../../dashboard/src/components/layout/WindowChrome.tsx'), 'utf-8');
    expect(chrome).toContain('useState(() => drawerWidthOf(readLayoutPrefs().drawerWidth))');
    expect(chrome).not.toMatch(/drawerWidth \?\? \d+/);
  });
});

describe('a device shell order write the Mac refuses (telefon-proje-sirala)', () => {
  it('tells the phone instead of failing silently', async () => {
    client.resetLauncherPrefsForTests();
    client.markDeviceShellPrefs();
    const failed = vi.fn();
    client.onDeviceProjectOrderFailed(failed);
    const realFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async () => new Response('{"error":"no"}', { status: 500, headers: { 'content-type': 'application/json' } })) as typeof fetch;
    vi.useFakeTimers();
    try {
      client.writeLayoutPrefs({ projectOrder: ['b', 'a'] });
      await vi.advanceTimersByTimeAsync(client.LAYOUT_WRITE_DEBOUNCE_MS + 10);
      vi.useRealTimers();
      await vi.waitFor(() => expect(failed).toHaveBeenCalledTimes(1));
    } finally {
      vi.useRealTimers();
      globalThis.fetch = realFetch;
      client.resetLauncherPrefsForTests();
    }
  });
});
