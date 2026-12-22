/**
 * "Girişleri al" (plan chrome-cookie-aktar, criterion 11, the approved drawing maket-a): the sheet
 * renders every drawn state (picking, the Keychain wait, done, denied, no browser, no login,
 * keeps-no-logins and the rest), the open tab's site is on top and ticked, there is no "select
 * all", the warning box carries the D12 text, the header names where the login goes, the button
 * is off with its reason in a chat whose browser is not running and absent outside the Mac app's
 * own project windows, and the page never posts a cookie itself (the shell does).
 */
import { readFileSync } from 'node:fs';
import { afterEach, describe, it, expect, vi } from 'vitest';
import { createElement } from '../../dashboard/node_modules/react/index.js';
import { renderToStaticMarkup } from '../../dashboard/node_modules/react-dom/server.node.js';

vi.mock('../../dashboard/src/context/I18nContext.js', () => ({
  useI18n: () => ({ locale: 'en', setLocale: () => {}, t: (key: string) => key }),
  I18nProvider: ({ children }: { children: unknown }) => children,
}));
const vaultNow = { vault: 'proj' as string | null };
vi.mock('../../dashboard/src/context/VaultContext.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  useVaultId: () => ({ vault: vaultNow.vault }),
}));

const { BrowserImportView, browserImportAvailable } = await import('../../dashboard/src/components/sleepy/super/BrowserImportSheet.js');
const { PanelBrowser } = await import('../../dashboard/src/components/sleepy/super/PanelBrowser.js');
const { GLOBAL_TEAM_VAULT } = await import('../../dashboard/src/lib/openAgents.js');

const noop = () => {};
const chrome = { id: 'chrome', name: 'Google Chrome', profiles: [{ dir: 'Profile 1', name: 'Work', account: 'owner@example.test' }], lastUsed: 'Profile 1' };
const sites = [
  { site: 'stripe.com', cookies: 14, lastUsed: Date.now() - 3_600_000, openHere: true },
  { site: 'payrails.com', cookies: 6, lastUsed: Date.now() - 86_400_000 * 3 },
];
type ViewProps = Parameters<typeof BrowserImportView>[0];
const view = (over: Partial<ViewProps> = {}): string => renderToStaticMarkup(createElement(BrowserImportView, {
  phase: { kind: 'pick' }, sources: [chrome], source: 'chrome', profile: 'Profile 1', sites, sitesReason: null,
  imported: [], identity: { kind: 'project' }, picked: new Set(['stripe.com']), query: '', removing: null,
  shownUrl: 'https://dashboard.stripe.com/payments',
  onClose: noop, onQuery: noop, onToggle: noop, onStart: noop, onRemove: noop, onRetry: noop, onSource: noop, onProfile: noop,
  ...over,
} as ViewProps));
const failed = (reason: string, site?: string) => view({ phase: { kind: 'fail', reason, site } });

describe('picking (the approved drawing)', () => {
  const html = view();
  it('the open tab\'s site is first and ticked, the others below it', () => {
    const first = html.indexOf('stripe.com'), second = html.indexOf('payrails.com');
    expect(first).toBeGreaterThan(-1);
    expect(second).toBeGreaterThan(first);
    const row = html.slice(html.lastIndexOf('<li', first), html.indexOf('</li>', first));
    expect(row).toContain('checked=""');
    expect(row).toContain('open in this tab');
    const other = html.slice(html.lastIndexOf('<li', second), html.indexOf('</li>', second));
    expect(other).not.toContain('checked=""');
  });
  it('no "select all"', () => {
    expect(html).not.toMatch(/select all|tümünü/i);
  });
  it('the warning box carries the D12 text, and the Keychain line is said', () => {
    const box = html.slice(html.indexOf('data-testid="bimport-warning"'));
    expect(box).toContain('Claude can do anything with your account on these sites (it asks before buying, sending or deleting) and can read these logins; a malicious page could trick it. Press Remove when the work is done.');
    expect(html).toContain('macOS will ask once for Google Chrome&#x27;s key.');
  });
  it('the button counts the picked sites and is off with none', () => {
    expect(html).toContain('Import 1 site(s)');
    expect(view({ picked: new Set() })).toMatch(/data-testid="bimport-go" disabled=""/);
  });
  it('the profile shows its name and account', () => {
    expect(html).toContain('Work · owner@example.test');
  });
});

describe('the copy names the browser he picked', () => {
  const brave = { id: 'brave', name: 'Brave', profiles: [{ dir: 'Default', name: 'Person 1' }] };
  it('the title, the Keychain line and the no-login hint', () => {
    const html = view({ sources: [chrome, brave], source: 'brave', profile: 'Default', sites: [sites[1]], picked: new Set() });
    expect(html).toContain('Logins from your Brave');
    expect(html).toContain('macOS will ask once for Brave&#x27;s key.');
    expect(html).toContain('if you just signed in in Brave, try again');
    expect(html).not.toContain('in Chrome');
  });
});

describe('the header names where the login goes (D12)', () => {
  it('the project\'s Claude', () => expect(view()).toContain('Into Claude&#x27;s browser (this project&#x27;s chats and routines)'));
  it('the Super Agent', () => expect(view({ identity: { kind: 'super' } })).toContain('Into the Super Agent&#x27;s browser'));
  it('a global member', () => expect(view({ identity: { kind: 'member', name: 'Jakob', scope: 'global' } })).toContain('Into Jakob&#x27;s browser (every project)'));
  it('a project member', () => expect(view({ identity: { kind: 'member', name: 'Jakob', scope: 'project' } })).toContain('Into Jakob&#x27;s browser (this project)'));
});

describe('every drawn state', () => {
  it('the Keychain wait', () => {
    const html = view({ phase: { kind: 'wait' } });
    expect(html).toContain('data-testid="bimport-wait"');
    expect(html).toContain('Allow it in the macOS window that opened');
    expect(html).toContain('Google Chrome Safe Storage');
  });
  it('done: the sites, the count, the reload and the skipped rows', () => {
    const html = view({ phase: { kind: 'done', answer: { ok: true, imported: [{ site: 'stripe.com', count: 14 }], skipped: 2, reloaded: true } } });
    expect(html).toContain('stripe.com imported');
    expect(html).toContain('14 cookies. The page was reloaded, Claude can go on.');
    expect(html).toContain('2 cookies skipped.');
  });
  it('denied: says so and offers another try', () => {
    const html = failed('keychain_denied');
    expect(html).toContain('data-reason="keychain_denied"');
    expect(html).toContain('Not allowed');
    expect(html).toContain('Try again');
  });
  it('no browser on this Mac: no retry', () => {
    const html = view({ phase: { kind: 'fail', reason: 'no_source' }, sources: [] });
    expect(html).toContain('No browser found');
    expect(html).not.toContain('Try again');
  });
  it('no login in the chosen profile', () => expect(failed('site_not_signed_in')).toContain('No login to import'));
  it('a temporary browser keeps no logins', () => {
    const html = failed('temp_browser');
    expect(html).toContain('This browser does not keep logins');
    expect(html).not.toContain('Try again');
  });
  it('a forged-looking row names its site; a paused import says to reopen the app', () => {
    expect(failed('cookie_unusable', 'stripe.com')).toContain('A login on stripe.com could not be imported.');
    const paused = failed('import_paused');
    expect(paused).toContain('Importing is paused');
    expect(paused).not.toContain('Try again');
  });
  it('the rest of the reasons have their own words, an unknown one the plain failure', () => {
    expect(failed('keychain_missing')).toContain('No key for this browser');
    expect(failed('not_live')).toContain('The browser is not running');
    expect(failed('unsupported_browser')).toContain('This browser version is not supported');
    expect(failed('something_new')).toContain('The import did not finish');
  });
  it('the open site with no login in this profile says so above the list', () => {
    const html = view({ sites: [sites[1]], picked: new Set() });
    expect(html).toContain('No login for dashboard.stripe.com');
  });
  it('a failed Remove says why by its row, and Remove stays pressable', () => {
    const html = view({ imported: [{ site: 'stripe.com', from: 'Chrome · Work', at: '2026-12-02T10:00:00Z', count: 14 }], removeFail: { site: 'stripe.com', reason: 'not_live' } });
    const line = html.slice(html.indexOf('data-testid="bimport-remove-fail"'));
    expect(line).toContain('Not removed: Usable once Claude opens its browser in this chat.');
    expect(html).toMatch(/<button type="button" class="bimport-link"(?![^>]*disabled)[^>]*>Remove<\/button>/);
  });
  it('reopen and busy have their own words; a reopen offers no retry', () => {
    for (const r of ['owner_page_only', 'server_gone']) {
      const html = failed(r);
      expect(html).toContain('The app has to be reopened');
      expect(html).not.toContain('Try again');
    }
    expect(failed('busy')).toContain('Another import is running');
  });
  it('a plain failure does not claim nothing changed (a timed-out answer may still have landed)', () => {
    expect(failed('write_failed')).not.toContain('Nothing was changed');
  });
  it('the imported list carries Remove', () => {
    const html = view({ imported: [{ site: 'stripe.com', from: 'Chrome · Work', at: '2026-12-02T10:00:00Z', count: 14 }] });
    const list = html.slice(html.indexOf('data-testid="bimport-imported"'));
    expect(list).toContain('stripe.com');
    expect(list).toContain('Chrome · Work');
    expect(list).toContain('>Remove</button>');
  });
});

describe('the owner\'s ticks survive the tab navigating', () => {
  const src = readFileSync('dashboard/src/components/sleepy/super/BrowserImportSheet.tsx', 'utf-8');
  it('the list reloads on a source, profile or target change only; the address is read, never a dependency', () => {
    // The sites effect is the one that posts to /browser-import/sites; its deps carry no address.
    const effect = src.slice(src.indexOf('/browser-import/sites'));
    expect(effect.slice(0, effect.indexOf('useEffect') === -1 ? undefined : effect.indexOf('useEffect'))).toMatch(/\}, \[api, source, profile, target\]\);/);
    expect(src).not.toMatch(/\[api, source, profile, target, shownUrl\]/);
    expect(src).toContain('hostSite(shownRef.current, list)');
  });
});

describe('the page never holds a key or a cookie value', () => {
  const src = readFileSync('dashboard/src/components/sleepy/super/BrowserImportSheet.tsx', 'utf-8');
  it('the import starts only through the shell command; the page never posts cookies itself', () => {
    expect(src).toContain("invoke<Answer>('browser_import', args)");
    expect(src).not.toMatch(/['"`]\/browser-import\/import/);
    expect(src).not.toMatch(/encrypted_value|Safe Storage password|cookies:\s*\[/);
  });
});

describe('where the button is drawn (D1, D13)', () => {
  const mac = (o: { tauri?: boolean; platform?: string; path?: string; search?: string } = {}) => {
    vi.stubGlobal('window', { ...(o.tauri === false ? {} : { __TAURI_INTERNALS__: {} }), location: { pathname: o.path ?? '/', search: o.search ?? '' } });
    vi.stubGlobal('navigator', { platform: o.platform ?? 'MacIntel', userAgent: '' });
  };
  afterEach(() => { vi.unstubAllGlobals(); vaultNow.vault = 'proj'; });

  it('only in the Mac app\'s own project windows', () => {
    mac(); expect(browserImportAvailable('proj')).toBe(true);
    expect(browserImportAvailable(GLOBAL_TEAM_VAULT)).toBe(false);
    expect(browserImportAvailable('')).toBe(false);
    // The Assistant window as the shell opens it: `/?assistant=1`, its hidden vault `__assistant__`.
    mac({ search: '?assistant=1' }); expect(browserImportAvailable('proj')).toBe(false);
    mac(); expect(browserImportAvailable('__assistant__')).toBe(false);
    mac({ platform: 'Win32' }); expect(browserImportAvailable('proj')).toBe(false);
    mac({ tauri: false }); expect(browserImportAvailable('proj')).toBe(false);
  });

  const panel = (props: Record<string, unknown>) => renderToStaticMarkup(createElement(PanelBrowser, { call: async () => null, superRunning: true, ...props } as never));

  it('a chat whose browser is not running: the button is off and says why; no link in its empty state', () => {
    mac();
    const html = panel({ importTarget: { kind: 'chat', chat: 'c1' }, chat: { frameKey: 'k1', state: null } });
    const btn = html.slice(html.indexOf('data-testid="panel-browser-import"'), html.indexOf('</button>', html.indexOf('data-testid="panel-browser-import"')));
    expect(btn).toContain('disabled=""');
    expect(btn).toContain('Usable once Claude opens its browser in this chat.');
    expect(html).not.toContain('data-testid="panel-browser-import-link"');
  });
  it('the Super panel: on, and its empty state links to the sheet', () => {
    mac();
    const html = panel({ importTarget: { kind: 'super' } });
    const at = html.indexOf('data-testid="panel-browser-import"');
    expect(at).toBeGreaterThan(-1);
    expect(html.slice(at, html.indexOf('>', at))).not.toContain('disabled');
    expect(html).toContain('data-testid="panel-browser-import-link"');
  });
  it('absent on the phone, without a target, in the Global team home, the Assistant window and outside the app', () => {
    mac();
    expect(panel({ importTarget: { kind: 'super' }, remote: true })).not.toContain('panel-browser-import');
    expect(panel({})).not.toContain('panel-browser-import');
    vaultNow.vault = GLOBAL_TEAM_VAULT;
    expect(panel({ importTarget: { kind: 'super' } })).not.toContain('panel-browser-import');
    vaultNow.vault = '__assistant__';
    expect(panel({ importTarget: { kind: 'chat', chat: 'c1' }, chat: { frameKey: 'k1', state: null } })).not.toContain('panel-browser-import');
    vaultNow.vault = 'proj';
    mac({ search: '?assistant=1' });
    expect(panel({ importTarget: { kind: 'chat', chat: 'c1' }, chat: { frameKey: 'k1', state: null } })).not.toContain('panel-browser-import');
    mac({ tauri: false });
    expect(panel({ importTarget: { kind: 'super' } })).not.toContain('panel-browser-import');
  });
});
