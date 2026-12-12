/**
 * An App's phone widgets, the owner's side (telefon-widget r2, D5, D7; widget-coklu-gorsel C4,
 * D15, G6; widget-ekleme-2 G0, G1). Status and refresh are the local desktop's only; preview and
 * off also serve the owner's phone session (G0). Consenting to a widget, turning a legacy widget
 * on and minting a phone install link are the owner's own tap (G1): the Apps page (the shell's
 * key on a same-origin click) or a KEPT phone; an agent, a script or `curl` gets 403
 * `owner_page_only`, a phone browser session 403 `not_kept`. Turning off is the safe direction:
 * any local caller (the CLI too).
 *
 *   GET  /api/apps/:slug/widget                 → WidgetStatus (with `widgets[]`)
 *   POST /api/apps/:slug/widget/preview {id}    → {doc, warnings, declSha, image}   (one read; nothing for the phone)
 *   POST /api/apps/:slug/widget/consent {id, declSha} → WidgetStatus   (owner page only; 409 when the declaration changed)
 *   POST /api/apps/:slug/widget {id, on:false}  → WidgetStatus   (one widget off)
 *   POST /api/apps/:slug/widget {on}            → WidgetStatus   (old call: off = all; on only for a legacy App's `main`, owner page only)
 *   POST /api/apps/:slug/widget/install {id?}   → {url, expiresAt}   (one-time, 10 min; id = the widget its copy draws)
 *   POST /api/apps/:slug/widget/refresh {id?}   → WidgetStatus
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { parseJsonBody, sendError, sendJson } from '../middleware.js';
import { requireLocalDesktop } from './agent-spawn-shared.js';
import { appsHomeDir, projectRootOf } from './apps.js';
import { getApp, type AppRecord } from '../../lib/apps/registry.js';
import { materializeWidgetMap, readWidgetStore, setOneWidgetOff, setWidgetConsent, setWidgetOff } from '../../lib/apps/widget/store.js';
import { WIDGET_ID_RE } from '../../lib/apps/widget/doc.js';
import { ownerInstallGate, widgetGate } from '../apps/widget-board.js';
import { bumpWidgets } from '../apps/widget-stamp.js';
import { WIDGET_SIZES, type WidgetSize } from '../../lib/apps/widget/doc.js';
import { appWidgets, declStates, mintInstallLinkReady, prepareWidgetAddress, previewWidget, refreshWidgetNow, syncWidgets, widgetStatus } from '../apps/widget-service.js';

type Params = Record<string, string>;

function appOf(contextRoot: string, slug: string, res: ServerResponse): AppRecord | null {
  const rec = getApp(appsHomeDir(), projectRootOf(contextRoot), slug);
  if (!rec) { sendError(res, 404, 'app_not_found', `No app "${slug}" in this project (dreamcontext apps list).`); return null; }
  return rec;
}

/** G1: the owner's page or a kept phone (widget-board.ts). */
const ownerOnly = ownerInstallGate;

function idOf(body: Record<string, unknown>, res: ServerResponse): string | null {
  const id = body.id;
  if (typeof id !== 'string' || !WIDGET_ID_RE.test(id)) { sendError(res, 400, 'bad_body', 'Send {"id": "<widget id>"} (a-z, 0-9 and -).'); return null; }
  return id;
}

function status(res: ServerResponse, rec: AppRecord): void {
  res.setHeader('Cache-Control', 'no-store');
  sendJson(res, 200, widgetStatus(rec));
}

export async function handleWidgetStatus(req: IncomingMessage, res: ServerResponse, params: Params, contextRoot: string): Promise<void> {
  if (!requireLocalDesktop(req, res)) return;
  const rec = appOf(contextRoot, params.slug, res);
  if (!rec) return;
  // The sheet's first open (D15): a legacy entry gets its map, so a later change of its declaration is "changed".
  try {
    const home = appsHomeDir();
    materializeWidgetMap(home, rec.hash, declStates(appWidgets(rec, readWidgetStore(home)[rec.hash])));
  } catch { /* the status still answers */ }
  status(res, rec);
}

/** After a widget was turned on: its permanent host first (bounded), then a read, at most 8 s. */
async function afterOn(rec: AppRecord, id: string): Promise<void> {
  await prepareWidgetAddress(rec.hash);
  await syncWidgets();
  await Promise.race([refreshWidgetNow(rec.hash, id), new Promise((r) => setTimeout(r, 8000))]);
}

export async function handleWidgetToggle(req: IncomingMessage, res: ServerResponse, params: Params, contextRoot: string): Promise<void> {
  if (!widgetGate(req, res, true)) return;
  const rec = appOf(contextRoot, params.slug, res);
  if (!rec) return;
  const body = (await parseJsonBody(req)) ?? {};
  if (typeof body.on !== 'boolean') { sendError(res, 400, 'bad_body', 'Send {"on": false}, {"id": "<widget>", "on": false}, or turn one on with "Telefona gönder" in the app.'); return; }
  const home = appsHomeDir();
  const a = appWidgets(rec, readWidgetStore(home)[rec.hash]);
  if (body.id !== undefined) {
    const id = idOf(body, res);
    if (!id) return;
    if (body.on) { sendError(res, 400, 'use_consent', 'Turn a widget on with its preview and "Telefona gönder" (POST /widget/consent).'); return; }
    if (!setOneWidgetOff(home, rec.hash, id, declStates(a)) && !(a?.widgets ?? []).some((w) => w.decl.id === id)) {
      sendError(res, 404, 'unknown_widget', `${rec.name} has no widget "${id}" (dreamcontext apps widget ${rec.slug}).`);
      return;
    }
    bumpWidgets();
    await syncWidgets();
    status(res, rec);
    return;
  }
  if (!body.on) {
    setWidgetOff(home, rec.hash);
    bumpWidgets();
    await syncWidgets();
    status(res, rec);
    return;
  }
  // The old `{on: true}`: only a legacy App's one widget (`main`), only the owner's tap.
  if (!ownerOnly(req, res)) return;
  if (!a) { sendError(res, 409, 'no_widget', `${rec.name} declares no widget (dreamcontext-app.json "widgets").`); return; }
  const main = a.widgets.find((w) => w.ds.legacy && w.decl.id === 'main');
  if (!main) { sendError(res, 400, 'use_consent', 'This App declares several widgets: turn each on with its preview and "Telefona gönder".'); return; }
  if (rec.stoppedByOwner) { sendError(res, 409, 'app_stopped', `${rec.name} is stopped. Start it first, then turn its widget on.`); return; }
  setWidgetConsent(home, rec.hash, main.ds, declStates(a), new Date(), { sizes: main.decl.sizes });
  bumpWidgets();
  await afterOn(rec, main.decl.id);
  status(res, rec);
}

export async function handleWidgetPreview(req: IncomingMessage, res: ServerResponse, params: Params, contextRoot: string): Promise<void> {
  if (!widgetGate(req, res, true)) return;
  const rec = appOf(contextRoot, params.slug, res);
  if (!rec) return;
  const body = (await parseJsonBody(req)) ?? {};
  const id = idOf(body, res);
  if (!id) return;
  const out = await Promise.race([
    previewWidget(rec, id),
    new Promise<{ ok: false; code: string; text: string }>((r) => { const t = setTimeout(() => r({ ok: false, code: 'timeout', text: 'The App did not answer in 30 s.' }), 30_000); t.unref?.(); }),
  ]);
  res.setHeader('Cache-Control', 'no-store');
  if (!out.ok) {
    const http = out.code === 'unknown_widget' ? 404 : out.code === 'not_running' ? 503 : 409;
    sendJson(res, http, { error: out.code, message: out.text });
    return;
  }
  sendJson(res, 200, { doc: out.doc, warnings: out.warnings, declSha: out.declSha, image: out.image });
}

export async function handleWidgetConsent(req: IncomingMessage, res: ServerResponse, params: Params, contextRoot: string): Promise<void> {
  if (!widgetGate(req, res, true)) return;
  // G1 before anything is looked up: a refused caller learns nothing about the App.
  if (!ownerOnly(req, res)) return;
  const rec = appOf(contextRoot, params.slug, res);
  if (!rec) return;
  const body = (await parseJsonBody(req)) ?? {};
  const id = idOf(body, res);
  if (!id) return;
  if (rec.stoppedByOwner) { sendError(res, 409, 'app_stopped', `${rec.name} is stopped. Start it first, then send its widget to the phone.`); return; }
  const home = appsHomeDir();
  const a = appWidgets(rec, readWidgetStore(home)[rec.hash]);
  const w = a?.widgets.find((x) => x.decl.id === id);
  if (!a || !w) { sendError(res, 404, 'unknown_widget', `${rec.name} declares no widget "${id}".`); return; }
  // The owner consents to what the preview showed: a declaration changed since is shown again first.
  if (body.declSha !== w.ds.declSha) { sendError(res, 409, 'decl_changed', "This widget's definition changed since the preview; look at the preview again."); return; }
  // The phone's Add (widget-ekleme-2 D4): on top of the board, at the size asked when allowed.
  const size = typeof body.size === 'string' && (WIDGET_SIZES as readonly string[]).includes(body.size) ? (body.size as WidgetSize) : undefined;
  setWidgetConsent(home, rec.hash, w.ds, declStates(a), new Date(), { size, sizes: w.decl.sizes });
  bumpWidgets();
  await afterOn(rec, id);
  status(res, rec);
}

export async function handleWidgetInstall(req: IncomingMessage, res: ServerResponse, params: Params, contextRoot: string): Promise<void> {
  if (!widgetGate(req, res, true)) return;
  // G1 before anything is looked up: a refused caller learns nothing about the App.
  if (!ownerOnly(req, res)) return;
  const rec = appOf(contextRoot, params.slug, res);
  if (!rec) return;
  const body = (await parseJsonBody(req)) ?? {};
  if (body.id !== undefined && (typeof body.id !== 'string' || !WIDGET_ID_RE.test(body.id))) { sendError(res, 400, 'bad_body', 'Send {"id"} of one of its widgets, or nothing.'); return; }
  const out = await mintInstallLinkReady(rec.hash, body.id as string | undefined);
  res.setHeader('Cache-Control', 'no-store');
  if ('error' in out) {
    const msg = out.error === 'widget_off' ? (body.id ? 'Turn this widget on first.' : 'Turn a widget on first.') : out.error === 'address_not_ready' ? 'The phone address is still starting; try again in a few seconds.' : 'The widget service is not running.';
    sendError(res, 409, out.error, msg);
    return;
  }
  sendJson(res, 200, out);
}

export async function handleWidgetRefresh(req: IncomingMessage, res: ServerResponse, params: Params, contextRoot: string): Promise<void> {
  if (!requireLocalDesktop(req, res)) return;
  const rec = appOf(contextRoot, params.slug, res);
  if (!rec) return;
  const body = (await parseJsonBody(req)) ?? {};
  const id = typeof body.id === 'string' && WIDGET_ID_RE.test(body.id) ? body.id : undefined;
  await Promise.race([refreshWidgetNow(rec.hash, id), new Promise((r) => setTimeout(r, 20_000))]);
  status(res, rec);
}
