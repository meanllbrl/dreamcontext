/**
 * The owner's own Share click on his Apps page (2026-11-08, `super/paylas-red`).
 *
 * Installed 0.41.5: "Share publicly" on his own app answered "Only the owner's own Apps page can
 * do this". The page sent the right Origin and `Sec-Fetch-Site`, but no owner key: the shell
 * handed its key to the notch window alone, and the Apps page lives in the Launcher (`main`) and
 * the project windows (`vault-*`). Replayed on the live server, the exact headers without the key
 * return that exact refusal. The fix is the shell's: those windows now get the key too.
 *
 * Here: with the key a page of the app sends, every owner-only Apps route lets the click through
 * (and Share publicly opens its grant); without the key, without an Origin, from another origin or
 * cross-site, the same click is refused as before. The last block ties the server's demand to the
 * shell's grant, so a route can never again ask a key the window that calls it cannot hold.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import * as share from '../../src/server/routes/apps-share.js';
import { handleAppDataShare, setAppsHomeForTests } from '../../src/server/routes/apps.js';
import { OWNER_KEY_HEADER, setOwnerKey } from '../../src/server/owner-key.js';
import { registerApp } from '../../src/lib/apps/registry.js';
import { OWNER_REOPEN_MESSAGE } from '../../src/server/routes/assistant.js';

const KEY = 'b7'.repeat(32);
const PORT = 4173;
const ORIGIN = `http://127.0.0.1:${PORT}`;
/** What a click on the Apps page sends from a window that holds the key (`api.ownerPost`). */
const OWNER_CLICK = { host: `127.0.0.1:${PORT}`, origin: ORIGIN, 'sec-fetch-site': 'same-origin', 'content-type': 'application/json', [OWNER_KEY_HEADER]: KEY };

type Handler = (req: IncomingMessage, res: ServerResponse, params: Record<string, string>, contextRoot: string) => Promise<void>;

/** Every route on the Apps page that decides in the owner's name, with a harmless target. */
const OWNER_ROUTES: Array<[string, Handler, Record<string, string>]> = [
  ['publish grant (Share, Share publicly)', share.handlePublishGrant, { slug: 'nope' }],
  // The owner's consent to share an app's hand-made data with the team (app-veri-ortak K3).
  ['team data consent', handleAppDataShare, { slug: 'nope' }],
  ['accept an invitation', share.handleSharedAccept, {}],
  ['install', share.handleInstall, {}],
  ['settings and keys', share.handleAppConfigSet, { slug: 'nope' }],
  ['update', share.handleUpdateApply, { slug: 'nope' }],
  ['undo an update', share.handleUpdateUndo, { slug: 'nope' }],
  ['auto-update', share.handleAutoUpdate, { slug: 'nope' }],
  ['my own copy', share.handleDetach, { slug: 'nope' }],
  ['uninstall', share.handleUninstall, { slug: 'nope' }],
  ['restore from trash', share.handleTrashRestore, {}],
  // Owner OR a card's one-time grant (app-onay-karti C2): with neither, refused as before.
  ['publish', share.handlePublish, { slug: 'nope' }],
  ['logo', share.handleAppLogoSet, { slug: 'nope' }],
  ['logo reset', share.handleAppLogoReset, { slug: 'nope' }],
];

let home: string;
let contextRoot: string;
const savedDesktop = process.env.DREAMCONTEXT_DESKTOP;

beforeAll(() => {
  process.env.DREAMCONTEXT_DESKTOP = '1';
  home = realpathSync(mkdtempSync(join(tmpdir(), 'dc-share-')));
  const project = join(home, 'proj');
  contextRoot = join(project, '_dream_context');
  mkdirSync(contextRoot, { recursive: true });
  const root = join(home, 'proj-apps', 'yuk-izleme');
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, 'dreamcontext-app.json'), JSON.stringify({ slug: 'yuk-izleme', name: 'Yuk Izleme' }));
  registerApp(home, { projectRoot: project, vault: 'v', slug: 'yuk-izleme', name: 'Yuk Izleme', root });
  setAppsHomeForTests(home);
});
afterAll(() => {
  setOwnerKey(null);
  if (savedDesktop === undefined) delete process.env.DREAMCONTEXT_DESKTOP; else process.env.DREAMCONTEXT_DESKTOP = savedDesktop;
  rmSync(home, { recursive: true, force: true });
});
beforeEach(() => setOwnerKey(KEY));

function post(headers: Record<string, string>, body: unknown = {}, remote = '127.0.0.1'): IncomingMessage {
  return Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), {
    method: 'POST', url: '/', headers,
    socket: { remoteAddress: remote, setTimeout() {} },
    setTimeout() {},
  }) as unknown as IncomingMessage;
}

async function call(h: Handler, params: Record<string, string>, headers: Record<string, string>, body: unknown = {}) {
  let status = 0;
  let out: Record<string, unknown> = {};
  const res = {
    writeHead(code: number) { status = code; },
    setHeader() {},
    end(data?: string) { try { out = JSON.parse(String(data)); } catch { out = {}; } },
  } as unknown as ServerResponse;
  await h(post(headers, body), res, params, contextRoot);
  return { status, body: out };
}

const without = (k: string) => Object.fromEntries(Object.entries(OWNER_CLICK).filter(([x]) => x !== k));

describe('the owner\'s click passes', () => {
  it('Share publicly on his own app opens a public grant (the click that was refused)', async () => {
    const r = await call(share.handlePublishGrant, { slug: 'yuk-izleme' }, OWNER_CLICK, { visibility: 'public' });
    expect(r.status).toBe(200);
    expect(r.body.visibility).toBe('public');
    expect(String(r.body.grant)).toMatch(/^[A-Za-z0-9_-]{20,}$/);
  });

  it('Share (private) opens a private grant', async () => {
    const r = await call(share.handlePublishGrant, { slug: 'yuk-izleme' }, OWNER_CLICK, { visibility: 'private' });
    expect(r.status).toBe(200);
    expect(r.body.visibility).toBe('private');
  });

  for (const [what, h, params] of OWNER_ROUTES) {
    it(`${what}: the gate lets the owner's click through`, async () => {
      const r = await call(h, params, OWNER_CLICK);
      expect(r.body.error).not.toBe('owner_page_only');
      expect(r.status).not.toBe(403);
    });
  }
});

describe('anything else is refused exactly as before', () => {
  const refusals: Array<[string, Record<string, string>]> = [
    ['the right headers without the key (what 0.41.5\'s Apps page sent)', without(OWNER_KEY_HEADER)],
    ['the key without an Origin (an agent\'s curl that read the key)', without('origin')],
    ['the key without Fetch Metadata', without('sec-fetch-site')],
    ['the key from another loopback port', { ...OWNER_CLICK, origin: 'http://127.0.0.1:5173' }],
    ['the key on a cross-site request', { ...OWNER_CLICK, 'sec-fetch-site': 'cross-site' }],
    ['a made-up key', { ...OWNER_CLICK, [OWNER_KEY_HEADER]: 'c9'.repeat(32) }],
  ];
  for (const [what, headers] of refusals) {
    it(`${what}: 403 owner_page_only on every owner route`, async () => {
      for (const [, h, params] of OWNER_ROUTES) {
        const r = await call(h, params, headers);
        expect(r.status).toBe(403);
        expect(r.body.error).toBe('owner_page_only');
      }
    });
  }

  it('a server the shell gave no key refuses even a perfect click', async () => {
    setOwnerKey(null);
    const r = await call(share.handlePublishGrant, { slug: 'yuk-izleme' }, OWNER_CLICK, { visibility: 'public' });
    expect(r.status).toBe(403);
    expect(r.body.error).toBe('owner_page_only');
  });

  it('outside the desktop app nothing reaches the owner gate', async () => {
    delete process.env.DREAMCONTEXT_DESKTOP;
    try {
      const r = await call(share.handlePublishGrant, { slug: 'yuk-izleme' }, OWNER_CLICK, { visibility: 'public' });
      expect(r.status).toBe(403);
      expect(r.body.error).toBe('forbidden');
    } finally { process.env.DREAMCONTEXT_DESKTOP = '1'; }
  });
});

describe('a refused click says what mends it (2026-11-09)', () => {
  // Installed 0.41.9 over a running 0.41.0, whose shell gave the key to the notch alone: Install
  // on the Apps page read "Only the owner's own Apps page can do this" until he reopened the app.
  const OLD = 'Only the owner\'s own Apps page can do this (a click in the dreamcontext app), or the one-time grant his Onayla on your request card opened (`--ask`).';
  const reopen: Array<[string, Record<string, string>]> = [
    ['his page without the key (a shell older than the page)', without(OWNER_KEY_HEADER)],
    ['his page with a key this server does not hold', { ...OWNER_CLICK, [OWNER_KEY_HEADER]: 'c9'.repeat(32) }],
  ];
  for (const [what, headers] of reopen) {
    it(`${what}: still 403 owner_page_only, read as "reopen dreamcontext"`, async () => {
      for (const [, h, params] of OWNER_ROUTES) {
        const r = await call(h, params, headers);
        expect(r.status).toBe(403);
        expect(r.body.error).toBe('owner_page_only');
        expect(r.body.message).toBe(OWNER_REOPEN_MESSAGE);
      }
    });
  }

  it('a server the shell gave no key: his perfect click reads "reopen" too', async () => {
    setOwnerKey(null);
    const r = await call(share.handleInstall, {}, OWNER_CLICK);
    expect(r.status).toBe(403);
    expect(r.body.message).toBe(OWNER_REOPEN_MESSAGE);
  });

  const others: Array<[string, Record<string, string>]> = [
    ['no Origin (an agent\'s curl)', without('origin')],
    ['no Fetch Metadata', without('sec-fetch-site')],
    ['another loopback port', { ...OWNER_CLICK, origin: 'http://127.0.0.1:5173' }],
    ['cross-site', { ...OWNER_CLICK, 'sec-fetch-site': 'cross-site' }],
  ];
  for (const [what, headers] of others) {
    it(`${what}: keeps the old sentence`, async () => {
      const r = await call(share.handleInstall, {}, headers);
      expect(r.status).toBe(403);
      expect(r.body.message).toBe(OLD);
    });
  }

  it('the page says the same sentence when the refusal comes from a server older than it', () => {
    const client = readFileSync(join(__dirname, '..', '..', 'dashboard', 'src', 'api', 'client.ts'), 'utf-8');
    const line = client.match(/export const OWNER_REOPEN_LINE = '([^']*)';/)?.[1];
    expect(line).toBe(OWNER_REOPEN_MESSAGE);
    expect(client).toMatch(/e\.code === 'owner_page_only' && isDesktop\(\)\) \{\s*throw new RequestError\(OWNER_REOPEN_LINE/);
  });
});

describe('the windows that draw the Apps page hold the key', () => {
  const tauri = join(__dirname, '..', '..', 'desktop', 'src-tauri');
  const caps = ['default', 'assistant', 'checklist', 'viewer', 'node-setup', 'splash'].map((c) => readFileSync(join(tauri, 'capabilities', `${c}.json`), 'utf-8'));
  const ownerKeyRs = readFileSync(join(tauri, 'src', 'owner_key.rs'), 'utf-8');
  const libRs = readFileSync(join(tauri, 'src', 'lib.rs'), 'utf-8');

  it('no static capability grants the key: theirs allow every loopback port, a web card\'s too', () => {
    for (const c of caps) expect(c).not.toMatch(/"allow-owner-key"/);
  });

  it('the shell grants it at runtime to the notch, the Launcher and the project windows, on the app\'s own port only', () => {
    expect(ownerKeyRs).toMatch(/const OWNER_WINDOWS: \[&str; 3\] = \["assistant", "main", "vault-\*"\];/);
    expect(ownerKeyRs).toMatch(/\[format!\("http:\/\/127\.0\.0\.1:\{port\}"\), format!\("http:\/\/localhost:\{port\}"\)\]/);
    expect(ownerKeyRs).toMatch(/\.local\(false\)/);
    expect(ownerKeyRs).toMatch(/\.permission\("allow-owner-key"\)/);
    // Granted right where the shell learns the port.
    expect(libRs).toMatch(/app\.manage\(DashboardPort\(port\)\);[\s\S]{0,500}owner_key::grant\(&app, port\)/);
  });

  it('the command answers the notch, the Launcher and the project windows, and only them', () => {
    const fn = ownerKeyRs.match(/fn is_owner_window\(label: &str\) -> bool \{([\s\S]*?)\n\}/)?.[1] ?? '';
    expect(fn).toMatch(/label == "assistant"/);
    expect(fn).toMatch(/label == "main"/);
    expect(fn).toMatch(/label\.starts_with\("vault-"\)/);
    expect(fn).not.toMatch(/inbox|viewer|checklist/);
    // The origin check stays: a window on another port or host is never the app's page.
    expect(ownerKeyRs).toMatch(/if !is_owner_window\(webview\.label\(\)\) \|\| !is_app_page\(&url, port\)/);
  });

  it('every owner-only Apps click goes through ownerPost, the one call that sends the key', () => {
    const dash = join(__dirname, '..', '..', 'dashboard', 'src', 'components', 'apps');
    const files = ['AppCard.tsx', 'ManageSheets.tsx', 'InstallSheet.tsx', 'SharedApps.tsx', 'AppDataNotice.tsx'].map((f) => readFileSync(join(dash, f), 'utf-8')).join('\n');
    for (const path of ['/data-share', '/publish/grant', '/apps/shared/accept', '/apps/install', '/config', '/update', '/update/undo', '/auto-update', '/apps/trash/restore', '/share/invite']) {
      expect(files).toMatch(new RegExp(`ownerPost[^\\n]*${path.replace(/\//g, '\\/')}`));
    }
    expect(files).not.toMatch(/api\.post[^\n]*\/(data-share|publish\/grant|uninstall|detach|config|auto-update|update\/undo|shared\/accept|trash\/restore)['`]/);
    expect(files).not.toMatch(/api\.post[^\n]*'\/apps\/install'/);
  });
});

/**
 * Every POST under /api/apps/ is one of three kinds (app-onay-karti, criterion 10). A new route
 * nobody classified fails here, so an action can never slip in beside the owner's gate.
 */
describe('every POST under /api/apps/ is classified', () => {
  const OWNER_ONLY = ['/api/apps/:slug/data-share', '/api/apps/shared/accept', '/api/apps/trash/restore', '/api/apps/:slug/publish/grant', '/api/apps/:slug/config', '/api/apps/:slug/logo/reset', '/api/apps/:slug/update/undo', '/api/apps/:slug/auto-update', '/api/apps/:slug/detach', '/api/apps/:slug/uninstall', '/api/apps/:slug/share/invite', '/api/apps/:slug/widget/install', '/api/apps/:slug/widget/consent'];
  const OWNER_OR_GRANT = ['/api/apps/install', '/api/apps/:slug/publish', '/api/apps/:slug/logo', '/api/apps/:slug/update'];
  /** Their own gates: a launch or embed token, the app's own chat, or only a read or an ask. */
  const AGENT_OPEN = ['/api/apps/launch-window', '/api/apps/embed-check', '/api/apps/install/preview', '/api/apps/requests', '/api/apps/requests/card/:proposal/shown', '/api/apps/requests/card/:proposal/receipt', '/api/apps/:slug/publish/grant/check', '/api/apps/:slug/update/check', '/api/apps/:slug/launch', '/api/apps/:slug/say', '/api/apps/:slug/chats/close', '/api/apps/:slug/chats/title', '/api/apps/:slug/stop', '/api/apps/:slug/snapshot', '/api/apps/:slug/call', '/api/apps/:slug/mcp-request', '/api/apps/:slug/schedules/:id', '/api/apps/:slug/sync-pause',
    // A phone widget: turning it ON is the owner's click inside the handler (the test below); off, a refresh and a preview (one read, nothing for the phone) are open.
    '/api/apps/:slug/widget', '/api/apps/:slug/widget/refresh', '/api/apps/:slug/widget/preview'];
  const index = readFileSync(join(__dirname, '..', '..', 'src', 'server', 'index.ts'), 'utf-8');
  const posts = [...index.matchAll(/router\.post\('(\/api\/apps\/[^']+)',\s*(\w+)\)/g)].map((m) => ({ path: m[1], handler: m[2] }));
  // Owner routes live in apps-share.ts and apps.ts (the team-data consent): both are read.
  const shareSrc = ['apps-share.ts', 'apps.ts', 'apps-widget.ts'].map((f) => readFileSync(join(__dirname, '..', '..', 'src', 'server', 'routes', f), 'utf-8')).join('\n');
  const bodyOf = (fn: string) => shareSrc.match(new RegExp(`export async function ${fn}\\([\\s\\S]*?\\n}\\n`))?.[0] ?? '';

  it('none is unclassified, none twice', () => {
    expect(posts.length).toBeGreaterThan(20);
    const all = [...OWNER_ONLY, ...OWNER_OR_GRANT, ...AGENT_OPEN];
    expect(new Set(all).size).toBe(all.length);
    for (const { path } of posts) expect(all, `unclassified POST ${path}`).toContain(path);
  });

  it('owner-only routes call ownerOnly; owner-or-grant routes call ownerOrGrant', () => {
    const handler = (path: string) => posts.find((p) => p.path === path)!.handler;
    for (const path of OWNER_ONLY) expect(bodyOf(handler(path)), path).toMatch(/ownerOnly\(req, res\)/);
    for (const path of OWNER_OR_GRANT) {
      const body = bodyOf(handler(path));
      expect(body, path).toMatch(/ownerOrGrant\(/);
      expect(body, path).not.toMatch(/ownerOnly\(req, res\)/);
    }
  });

  it('a phone widget turns ON only on the owner\'s click, and the page asks with his key', () => {
    const toggle = bodyOf('handleWidgetToggle');
    // The only ON in the toggle (a legacy App's main) comes after the owner check; a widget id is never turned on there.
    expect(toggle.indexOf('if (!ownerOnly(req, res)) return;')).toBeGreaterThan(0);
    expect(toggle.indexOf('if (!ownerOnly(req, res)) return;')).toBeLessThan(toggle.indexOf('setWidgetConsent('));
    expect(toggle.match(/setWidgetConsent\(/g)).toHaveLength(1);
    expect(toggle).toMatch(/if \(body\.on\) \{ sendError\(res, 400, 'use_consent'/);
    const consent = bodyOf('handleWidgetConsent');
    expect(consent.indexOf('if (!ownerOnly(req, res)) return;')).toBeLessThan(consent.indexOf('setWidgetConsent('));
    const page = readFileSync(join(__dirname, '..', '..', 'dashboard', 'src', 'components', 'apps', 'WidgetSheet.tsx'), 'utf-8');
    expect(page).toMatch(/ownerPost<WidgetStatusView>\(`\$\{path\}\/consent`/);
    expect(page).toMatch(/ownerPost<[^>]+>\(`\$\{path\}\/install`/);
  });

  it('the request routes are registered before the :slug routes', () => {
    const at = (s: string) => index.indexOf(s);
    expect(at("router.post('/api/apps/requests'")).toBeGreaterThan(0);
    expect(at("router.get('/api/apps/requests/:id'")).toBeLessThan(at("router.post('/api/apps/:slug/publish'"));
    expect(at("router.get('/api/apps/requests/:id/logo'")).toBeLessThan(at("router.get('/api/apps/requests/:id'"));
  });
});
