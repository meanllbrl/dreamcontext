/**
 * An App's phone widget, the owner's side (telefon-widget r2, D5, D7). Every route is the local
 * desktop's only. Turning a widget ON and minting a phone install link are the owner's own tap on
 * the Apps page (the shell's key on a same-origin click): an agent, a script or `curl` gets 403
 * `owner_page_only`. Turning it OFF is the safe direction: any local caller (the CLI too).
 *
 *   GET  /api/apps/:slug/widget          → WidgetStatus
 *   POST /api/apps/:slug/widget {on}     → WidgetStatus
 *   POST /api/apps/:slug/widget/install  → {url, expiresAt}   (one-time, 10 min; on the App's
 *                                         permanent host when it is live, else the quick address)
 *   POST /api/apps/:slug/widget/refresh  → WidgetStatus       (read the App now)
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { parseJsonBody, sendError, sendJson } from '../middleware.js';
import { requireLocalDesktop } from './agent-spawn-shared.js';
import { fromOwnerPage, ownerRefusalMessage } from './assistant.js';
import { appsHomeDir, projectRootOf } from './apps.js';
import { getApp, type AppRecord } from '../../lib/apps/registry.js';
import { setWidgetOff, setWidgetOn } from '../../lib/apps/widget/store.js';
import { mintInstallLinkReady, prepareWidgetAddress, refreshWidgetNow, syncWidgets, widgetStatus } from '../apps/widget-service.js';

type Params = Record<string, string>;

function appOf(contextRoot: string, slug: string, res: ServerResponse): AppRecord | null {
  const rec = getApp(appsHomeDir(), projectRootOf(contextRoot), slug);
  if (!rec) { sendError(res, 404, 'app_not_found', `No app "${slug}" in this project (dreamcontext apps list).`); return null; }
  return rec;
}

function ownerOnly(req: IncomingMessage, res: ServerResponse): boolean {
  if (fromOwnerPage(req)) return true;
  sendError(res, 403, 'owner_page_only', ownerRefusalMessage(req, "Only the owner turns a phone widget on, with a click on the App's card in the dreamcontext app. Turning it off works from anywhere (dreamcontext apps widget <slug> off)."));
  return false;
}

export async function handleWidgetStatus(req: IncomingMessage, res: ServerResponse, params: Params, contextRoot: string): Promise<void> {
  if (!requireLocalDesktop(req, res)) return;
  const rec = appOf(contextRoot, params.slug, res);
  if (!rec) return;
  res.setHeader('Cache-Control', 'no-store');
  sendJson(res, 200, widgetStatus(rec));
}

export async function handleWidgetToggle(req: IncomingMessage, res: ServerResponse, params: Params, contextRoot: string): Promise<void> {
  if (!requireLocalDesktop(req, res)) return;
  const rec = appOf(contextRoot, params.slug, res);
  if (!rec) return;
  const body = (await parseJsonBody(req)) ?? {};
  if (typeof body.on !== 'boolean') { sendError(res, 400, 'bad_body', 'Send {"on": true} or {"on": false}.'); return; }
  if (body.on) {
    if (!ownerOnly(req, res)) return;
    const st = widgetStatus(rec);
    if (!st.declared) { sendError(res, 409, 'no_widget', `${rec.name} declares no widget (dreamcontext-app.json "widget").`); return; }
    if (rec.stoppedByOwner) { sendError(res, 409, 'app_stopped', `${rec.name} is stopped. Start it first, then turn its widget on.`); return; }
    setWidgetOn(appsHomeDir(), rec.hash);
    // W-ADDR: the App's permanent host comes up first (bounded), so no quick tunnel starts for it.
    await prepareWidgetAddress(rec.hash);
  } else {
    setWidgetOff(appsHomeDir(), rec.hash);
  }
  await syncWidgets();
  if (body.on) await Promise.race([refreshWidgetNow(rec.hash), new Promise((r) => setTimeout(r, 8000))]);
  res.setHeader('Cache-Control', 'no-store');
  sendJson(res, 200, widgetStatus(rec));
}

export async function handleWidgetInstall(req: IncomingMessage, res: ServerResponse, params: Params, contextRoot: string): Promise<void> {
  if (!requireLocalDesktop(req, res)) return;
  const rec = appOf(contextRoot, params.slug, res);
  if (!rec) return;
  if (!ownerOnly(req, res)) return;
  const out = await mintInstallLinkReady(rec.hash);
  res.setHeader('Cache-Control', 'no-store');
  if ('error' in out) {
    const msg = out.error === 'widget_off' ? 'Turn the widget on first.' : out.error === 'address_not_ready' ? 'The phone address is still starting; try again in a few seconds.' : 'The widget service is not running.';
    sendError(res, 409, out.error, msg);
    return;
  }
  sendJson(res, 200, out);
}

export async function handleWidgetRefresh(req: IncomingMessage, res: ServerResponse, params: Params, contextRoot: string): Promise<void> {
  if (!requireLocalDesktop(req, res)) return;
  const rec = appOf(contextRoot, params.slug, res);
  if (!rec) return;
  await Promise.race([refreshWidgetNow(rec.hash), new Promise((r) => setTimeout(r, 20_000))]);
  res.setHeader('Cache-Control', 'no-store');
  sendJson(res, 200, widgetStatus(rec));
}
