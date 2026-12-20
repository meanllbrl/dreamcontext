import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useApi, useVault } from '../../context/VaultContext';
import { useI18n } from '../../context/I18nContext';
import { ConfigSheet, ConfirmSheet, Sheet, UpdateSheet, useShareT } from './ShareSheets';
import { AppIcon } from './AppIcon';
import { About, CanList, FactStrip, ProductTop, Shots, WhatsNew, shortDate, type CanLine, type StoreEntry } from './StorePage';
import { askAgentSoon as askAgent, handOff } from './handOff';
import { routePublish } from './publishHandoff';
import { openSuperFromPage, readSuperPresence, sendFromPage } from '../../lib/superPageBridge';
import { settingsPrompt } from './settingsPrompt';
import { appWords } from './appWords';
import { confirmAction } from '../../lib/desktop';
import { copyPreservingUnicode } from '../../lib/clipboard';
import { AppDataLine, AppDataTileLine, type AppDataView } from './AppDataNotice';
import { LiveShareButton } from '../shares/ShareSheet';
import { isMacPhoneSurface } from '../../lib/phoneSurface';
import { WidgetSheet } from './WidgetSheet';
import { revealPath } from '../../lib/reveal';
import { PhoneInstallSheet } from '../phone/glass/PhoneInstallSheet';
import { PgIcon } from '../phone/glass/icons';
import './appTile.css';

/** One app as `GET /api/apps` returns it (src/server/routes/apps.ts `publicStatus`). */
export interface AppRow {
  slug: string;
  /** Its one address on this Mac (apps-tek-yer D3): the key of its tile and its sheet. */
  hash: string;
  name: string;
  /** The project it works in, as the vault registry names it now (C2); every request about it carries it (D5a). */
  vault: string;
  projectName: string;
  /** Its project is not on this Mac: shown, never acted on. */
  orphan?: boolean;
  /** Its code folder (owner desktop only). */
  root?: string;
  state: 'stopped' | 'starting' | 'running' | 'updating' | 'error' | string;
  stoppedByOwner?: boolean;
  lastError?: string | null;
  warnings?: string[];
  iconIssue?: { code: 'dreamcontext_logo' | 'not_servable' } | null;
  windows?: number;
  hasBackend?: boolean;
  unguarded?: boolean;
  portFallback?: boolean;
  agent?: string | null;
  agentState?: 'ready' | 'needs_approval' | 'missing' | null;
  hasIcon?: boolean;
  /** The owner's own logo from Settings, and its stamp (busts the card's image cache). */
  logo?: boolean;
  iconStamp?: number | null;
  /** Still the letter `apps new` drew: drawn as the monogram fallback. */
  iconPlaceholder?: boolean;
  actions?: Array<{ id: string; title: string }>;
  /** What its tools do and whether the backend serves them (app-araclari §5, `publicStatus`). */
  tools?: { count: number; change: number; audit: 'ok' | 'drift' | 'unaudited' | 'unknown' | string; missing: string[] } | null;
  schedules?: Array<{ id: string; enabled: boolean; next: string | null; last: { at: string; status: string; code: string | null } | null }>;
  mcp?: Array<{ name: string; state: string; source: string | null; message?: string }>;
  /** It declares a phone widget (telefon-widget D7). */
  widget?: boolean;
  /** How many phone widgets it declares (widget-coklu-gorsel C4). */
  widgets?: number;
  /** On the phone only (app-sabit-pwa C5): this Mac can open it on its own permanent address. */
  phone?: { canOpen: boolean };
  /** Shared apps (src/server/routes/apps-share.ts `shareStatus`). */
  origin?: 'own' | 'installed';
  source?: { fullName: string; owner: string; mode?: 'following' | 'own'; public: boolean; autoUpdate: boolean; available: string | null; problem: 'no_access' | 'moved' | 'not_forward' | null; lastCheck?: string | null; lastUpdate?: { to: string; at: string; auto: boolean; depsFailed?: string } | null } | null;
  provenance?: { fullName: string } | null;
  publish?: { fullName: string; public: boolean; at: string } | null;
  /** Own published app whose files differ from the last publish (app-onay-karti D11). */
  unpublished?: boolean;
  configCount?: number;
  configMissing?: string[];
  /** The same fields by their labels, for the card's "Waiting for settings: …" line. */
  configMissingLabels?: string[];
  /** Its team data (app-veri-ortak K9): mode, counts, the paths awaiting the owner, a pull landing. */
  data?: AppDataView;
}

/** `live`: the live-link form (asked for by the app window's own Paylaş button). */
export type ShareOpen = 'config' | 'update' | 'detach' | 'uninstall' | 'live' | 'widget' | null;

function when(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

const STATE_TONE: Record<string, string> = {
  running: 'good', starting: 'busy', updating: 'busy', error: 'bad', stopped: 'idle', idle: 'idle',
};

/** The icon URL the page may draw: a raster the app really has, never the placeholder letter. */
export function appIconSrc(app: Pick<AppRow, 'slug' | 'hasIcon' | 'iconPlaceholder' | 'iconStamp'>, vault: string, canLaunch: boolean): string | null {
  // `r` busts the image cache when the owner's logo changes (the URL stays the same otherwise).
  // The phone (canLaunch false) draws it too: the icon route serves an exposed project's App there.
  return app.hasIcon && !app.iconPlaceholder && (canLaunch || isMacPhoneSurface()) ? `/api/apps/${encodeURIComponent(app.slug)}/icon?vault=${encodeURIComponent(vault)}${app.iconStamp ? `&r=${app.iconStamp}` : ''}` : null;
}

/**
 * The state a tile shows. A backend the idle sweep stopped is `idle` ("Açınca başlar"): opening it
 * starts it, so it never reads as "Durduruldu", which is only the owner's own Stop (apps-server-off).
 */
export function stateOf(app: Pick<AppRow, 'state' | 'stoppedByOwner'>): string {
  if (app.stoppedByOwner) return 'stopped';
  return app.state === 'stopped' ? 'idle' : app.state;
}

/** One small badge per tile, the most useful first: settings missing, an update, my own copy. */
function tileBadge(app: AppRow): { key: string; tone: 'warn' | 'accent' | 'plain' } | null {
  if ((app.configMissing?.length ?? 0) > 0) return { key: 'store.badge.settings', tone: 'warn' };
  if (app.state === 'error') return { key: 'store.badge.problem', tone: 'warn' };
  if (app.origin === 'installed' && app.source?.available) return { key: 'store.badge.update', tone: 'accent' };
  if (app.origin === 'installed' && !app.source && app.provenance) return { key: 'store.badge.ownCopy', tone: 'plain' };
  return null;
}

/** An own published app's tile line (K7): shared, public, or a newer version not out yet. */
function sharedLine(app: AppRow): string | null {
  if (!app.publish || (app.origin === 'installed' && app.source)) return null;
  return app.unpublished ? 'store.tile.unpublished' : app.publish.public ? 'store.tile.public' : 'store.tile.shared';
}

/** Launch or stop: the tile's Open and the page's Open/Stop share it. */
function useRun(slug: string, onChanged: () => void) {
  const api = useApi();
  const [busy, setBusy] = useState<'launch' | 'stop' | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const run = async (kind: 'launch' | 'stop') => {
    setBusy(kind); setErr(null);
    try { await api.post(`/apps/${encodeURIComponent(slug)}/${kind}`, kind === 'launch' ? { owner: true } : {}); onChanged(); } catch (e) { setErr((e as Error).message); } finally { setBusy(null); }
  };
  return { busy, err, setErr, run };
}

// ─── "Telefonda aç" (app-sabit-pwa D9, C5): the phone opens an App on its own permanent address ───

/** The phone route that mints the owner-open ticket and answers the App's install page URL. */
export function phoneOpenPath(hash: string): string {
  return `/handsfree/apps/${encodeURIComponent(hash)}/open`;
}

/** The only page the answer may send the phone to: the App host's install page. */
const PHONE_INSTALL_PATH = '/__share/install';
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

/**
 * The answer's `url`, if it is the App host's install page: https (http only on loopback, the
 * local verify's stand-in hosts) and exactly `/__share/install`. Anything else is refused, so a
 * bad answer can never send the phone somewhere else.
 */
export function phoneOpenUrl(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length > 2048) return null;
  let u: URL;
  try { u = new URL(raw); } catch { return null; }
  const secure = u.protocol === 'https:' || (u.protocol === 'http:' && LOOPBACK_HOSTS.has(u.hostname));
  if (!secure || u.username || u.password || u.pathname !== PHONE_INSTALL_PATH) return null;
  return u.toString();
}

/** The i18n key of a refused open (C5), or null: the server's own message then shows. */
export function phoneOpenErrorKey(status: number, code: string): string | null {
  if (status === 403 && code === 'not_kept') return 'apps.phone.err.notKept';
  if (status === 404) return 'apps.phone.err.notFound';
  if (status === 409 && code === 'no_fixed_address') return 'apps.phone.err.noAddress';
  if (status === 409 && code === 'app_stopped') return 'apps.phone.err.stopped';
  if (status === 409 && code === 'edge_full') return 'apps.phone.err.full';
  if (status === 503 && code === 'host_not_ready') return 'apps.phone.err.notReady';
  if (status === 503 && code === 'address_down') return 'apps.phone.err.addressDown';
  if (status === 503 && code === 'edge_outdated') return 'apps.phone.err.edgeOutdated';
  return null;
}

export type PhoneOpenResult = { ok: true } | { ok: false; key: string | null; message: string };

/**
 * Where one tap's open stands, for the line under its button: `ask` = the Mac is being asked,
 * `address` = the App's permanent address is being made at dreamcontext.app, `reach` = it is made
 * and the Mac waits for it to answer through Cloudflare (the server's `step`).
 */
export type PhoneOpenStep = 'ask' | 'address' | 'reach';

function errFacts(e: unknown): { status: number; code: string; message: string; step: string; name: string } {
  const x = e as { status?: unknown; code?: unknown; message?: unknown; step?: unknown; name?: unknown } | null;
  return {
    name: typeof x?.name === 'string' ? x.name : '',
    status: typeof x?.status === 'number' ? x.status : 0,
    code: typeof x?.code === 'string' ? x.code : '',
    message: typeof x?.message === 'string' ? x.message : String(e),
    step: typeof x?.step === 'string' ? x.step : '',
  };
}

/**
 * How long one tap keeps "Açılıyor" while the App's address comes up. A fresh host record takes
 * 60-200 s to route at Cloudflare (measured 7 Dec: 66 s on the Mac, 150-200 s on the phone), so
 * 40 s ended in "try again" while the address was still coming (telefon-app-acilis-hiz). Every
 * phone-openable App is now kept warm, so this is the rare cold path's ceiling, not its wait.
 */
export const PHONE_OPEN_PATIENCE_MS = 180_000;

/**
 * A failure on the way to the Mac, not its answer: the phone's own request deadline (`timeout`) or
 * a connection that dropped (fetch's TypeError, "Load failed"). Asked again within the patience.
 * A 2xx whose body is not JSON (a captive portal page) is neither: it fails at once.
 */
function lostOnTheWay(f: { status: number; code: string; name: string }): boolean {
  if (f.status === 0) return f.code === 'timeout' || f.name === 'TypeError';
  // Cloudflare's own page while the tunnel is down (no JSON code from the Mac): still on the way.
  return (f.status === 502 || f.status === 504 || f.status === 530) && f.code === '';
}

/** The longest pause between asks while the connection keeps dropping at once (an offline phone). */
const LOST_PAUSE_MAX_MS = 5000;

/**
 * Ask the Mac for the App's install page and go there. `503 host_not_ready` (its address is still
 * coming up; the minted ticket keeps the host in the set) and a request lost on the way are asked
 * again until {@link PHONE_OPEN_PATIENCE_MS} ran out (the last ask may still run its own 25 s
 * deadline), then the reason in the owner's words; each
 * answer's step goes to `onStep`. Every other refusal (`address_down` included: the lease failed,
 * waiting will not help) answers at once.
 * `post`, `go` and `now` are injected so the flow is tested without a browser.
 */
export async function openAppOnPhone(
  hash: string, post: (path: string) => Promise<unknown>, go: (url: string) => void,
  o: { now?: () => number; patienceMs?: number; pauseMs?: number; alive?: () => boolean; onStep?: (step: PhoneOpenStep) => void } = {},
): Promise<PhoneOpenResult> {
  const now = o.now ?? Date.now;
  // The tile left the screen (another tab, another project): stop asking and never move the phone.
  const alive = o.alive ?? (() => true);
  const gone: PhoneOpenResult = { ok: false, key: null, message: '' };
  const until = now() + (o.patienceMs ?? PHONE_OPEN_PATIENCE_MS);
  const pause = o.pauseMs ?? 500;
  // Doubles on each dropped connection (an offline phone fails at once), back to `pause` on an answer.
  let lostPause = pause;
  o.onStep?.('ask');
  for (;;) {
    try {
      const r = await post(phoneOpenPath(hash));
      if (!alive()) return gone;
      const url = phoneOpenUrl((r as { url?: unknown } | null)?.url);
      if (!url) return { ok: false, key: 'apps.phone.err.badUrl', message: '' };
      go(url);
      return { ok: true };
    } catch (e) {
      const f = errFacts(e);
      if (!alive()) return gone;
      // A request that timed out on the way (the phone's 25 s deadline over a slow tunnel) is asked
      // again too: it was the owner's "timeout" and a second Open (telefon-app-acilis-hiz).
      const lost = lostOnTheWay(f);
      const notReady = f.status === 503 && f.code === 'host_not_ready';
      if ((lost || notReady) && now() < until) {
        if (f.step === 'address' || f.step === 'reach') o.onStep?.(f.step);
        const wait = lost ? lostPause : pause;
        // `pause` 0 (the tests) turns the backoff off too.
        lostPause = lost && pause > 0 ? Math.min(lostPause * 2, LOST_PAUSE_MAX_MS) : pause;
        if (wait > 0) await new Promise((res) => setTimeout(res, wait));
        if (!alive()) return gone;
        continue;
      }
      // Patience ran out on the way: the Mac never answered, said in the owner's words, never the
      // browser's or the request layer's English.
      if (lost) return { ok: false, key: 'apps.phone.err.unreachable', message: f.message };
      // No code from the Mac (a 2xx that was not JSON, a captive portal or an edge HTML page): the
      // answer never came from the Mac, so its words are ours, never the browser's or a bare status.
      const key = phoneOpenErrorKey(f.status, f.code) ?? (f.code === '' ? 'apps.phone.err.unreachable' : null);
      return { ok: false, key, message: f.message };
    }
  }
}

/** "Telefonda aç" is offered only on the phone, for an App this Mac can put on its permanent address. */
export function canOpenOnPhone(app: Pick<AppRow, 'phone' | 'orphan'>, phoneSurface: boolean): boolean {
  return phoneSurface && !app.orphan && app.phone?.canOpen === true;
}

/** How long "Açılıyor" may hold after the phone was sent to the install page before the button is free again. */
export const PHONE_OPEN_RELEASE_MS = 4000;

type ReturnWatchTarget = Pick<Window, 'addEventListener' | 'removeEventListener'> & { document: Pick<Document, 'visibilityState'> };

/**
 * After "Telefonda aç" sent the phone away, free the button when the user comes back: a back
 * swipe restores this page from the bfcache (`pageshow` persisted), a return to the installed
 * app makes it visible again, and a navigation that never left (a download, a refused open)
 * runs out after `ms`. Returns the cleanup; `release` runs at most once.
 */
export function watchPhoneReturn(win: ReturnWatchTarget, release: () => void, ms = PHONE_OPEN_RELEASE_MS): () => void {
  let done = false;
  const finish = () => { if (done) return; done = true; cleanup(); release(); };
  const onShow = (e: Event) => { if ((e as PageTransitionEvent).persisted) finish(); };
  const onVisible = () => { if (win.document.visibilityState === 'visible') finish(); };
  const timer = setTimeout(finish, ms);
  function cleanup() {
    clearTimeout(timer);
    win.removeEventListener('pageshow', onShow);
    win.removeEventListener('visibilitychange', onVisible);
  }
  win.addEventListener('pageshow', onShow);
  win.addEventListener('visibilitychange', onVisible);
  return () => { done = true; cleanup(); };
}

/**
 * The progress line of an open in flight: its step, and past the first moment the seconds since the
 * tap ("Adresi hazırlanıyor" · "24 sn"). Two parts: only the step is a live region, so a screen
 * reader says each new step once, never a number every second.
 */
export function phoneOpenProgress(step: PhoneOpenStep, elapsedMs: number, t: (key: string) => string): { step: string; seconds: string | null } {
  const s = Math.max(0, Math.floor(elapsedMs / 1000));
  return { step: t(`apps.phone.step.${step}`), seconds: s < 2 ? null : t('apps.phone.step.seconds').replace('{n}', String(s)) };
}

/** The line under "Açılıyor…" while an open runs (tile and page alike). */
function PhoneOpenProgressLine({ progress }: { progress: { step: string; seconds: string | null } | null }) {
  if (!progress) return null;
  return (
    <p className="app-card__muted" data-testid="app-phone-progress">
      <span role="status">{progress.step}</span>
      {progress.seconds && <span aria-hidden="true"> · {progress.seconds}</span>}
    </p>
  );
}

function usePhoneOpen(hash: string) {
  const api = useApi();
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [leaving, setLeaving] = useState(0);
  const [step, setStep] = useState<PhoneOpenStep | null>(null);
  const [since, setSince] = useState(0);
  const [, tick] = useState(0);
  // The line's seconds move while the open runs (and stop once the phone has left for the App).
  useEffect(() => {
    if (!busy || !step) return;
    const id = window.setInterval(() => tick((n) => n + 1), 1000);
    return () => window.clearInterval(id);
  }, [busy, step]);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  // The page may never unload (bfcache, a return from the installed app): busy is cleared then.
  useEffect(() => {
    if (!leaving) return;
    return watchPhoneReturn(window, () => { setBusy(false); setStep(null); });
  }, [leaving]);
  const open = async () => {
    if (busy) return;
    setBusy(true); setErr(null); setSince(Date.now()); setStep(null);
    const r = await openAppOnPhone(hash, (path) => api.post(path, {}), (url) => window.location.assign(url), {
      alive: () => mounted.current,
      onStep: (s) => { if (mounted.current) setStep(s); },
    });
    if (!mounted.current) return;
    setStep(null);
    if (r.ok) { setLeaving((n) => n + 1); return; }
    setErr(r.key ? t(r.key) : r.message); setBusy(false);
  };
  const progress = busy && step ? phoneOpenProgress(step, Date.now() - since, t) : null;
  return { busy, err, open, progress };
}

/**
 * A tile on the Apps shelf (app-paylasim-magaza r2 section 2): the icon carries it, then the name,
 * one line (its state, or who it came from), at most one badge, and Open. The tile opens the app's
 * own page, where everything else lives.
 */
export function AppTile({ app, vault, canLaunch: surfaceCanLaunch, onOpen, onChanged, glass }: {
  app: AppRow; vault: string; canLaunch: boolean; onOpen: () => void; onChanged: () => void;
  /** The phone's glass Apps tab (pwa-liquid-glass D18, decision A): a tap opens the App on its own
   *  address, ⋯ raises the install sheet, and with the Mac asleep the tap wakes it. */
  glass?: { asleep: boolean; onAsleep: () => void };
}) {
  // An orphan (its project is not on this Mac) is shown, never acted on: nothing here sends a request.
  const canLaunch = surfaceCanLaunch && !app.orphan;
  const { t } = useI18n();
  const ts = useShareT();
  const state = stateOf(app);
  const live = (app.windows ?? 0) > 0;
  const { busy, err, run } = useRun(app.slug, onChanged);
  const phone = usePhoneOpen(app.hash);
  const onPhone = canOpenOnPhone(app, isMacPhoneSurface());
  const [installOpen, setInstallOpen] = useState(false);
  const badge = tileBadge(app);
  const shared = sharedLine(app);
  const sub = glass?.asleep ? t('phone.apps.asleep') : app.orphan ? t('apps.orphan')
    : app.origin === 'installed' && app.source ? ts('store.by', { who: app.source.owner }) : shared && !live && state !== 'running' && state !== 'error' ? t(shared) : `${t(`apps.state.${state}`)}${live ? ` · ${t('apps.windowOpen')}` : ''}`;
  const tileTap = !glass ? onOpen
    : () => { if (glass.asleep) glass.onAsleep(); else if (onPhone) void phone.open(); else onOpen(); };
  return (
    <article className="app-tile" data-state={state}>
      {glass && onPhone ? (
        <>
          <button type="button" className="app-tile__more" aria-label={t('phone.apps.more')} onClick={() => setInstallOpen(true)} data-testid="app-phone-more">
            <PgIcon name="more" size={20} stroke={2.4} />
          </button>
          <PhoneInstallSheet
            open={installOpen}
            name={app.name}
            onOpen={() => { setInstallOpen(false); if (glass.asleep) glass.onAsleep(); else void phone.open(); }}
            onClose={() => setInstallOpen(false)}
            labels={{
              title: t('phone.install.title').replace('{name}', () => app.name), sub: t('phone.install.sub'), step1: t('phone.install.step1'),
              step2a: t('phone.install.step2a'), step2b: t('phone.install.step2b'), step2c: t('phone.install.step2c'),
              step3a: t('phone.install.step3a'), step3b: t('phone.install.step3b'), step3c: t('phone.install.step3c'),
              open: t('phone.install.open'), notNow: t('phone.install.notNow'),
            }}
          />
        </>
      ) : null}
      <button type="button" className="app-tile__open" onClick={tileTap} aria-label={ts('store.openPage', { name: app.name })}>
        <AppIcon src={appIconSrc(app, vault, canLaunch)} name={app.name} slug={app.slug} size={64} running={state === 'running'} />
        <span className="app-tile__text">
          <span className="app-tile__name">{app.name}</span>
          <span className={`app-tile__sub app-card__state--${app.orphan ? 'idle' : STATE_TONE[state] ?? 'idle'}`}>{sub}{!app.orphan && app.projectName && <span className="app-tile__project"> · {app.projectName}</span>}</span>
        </span>
      </button>
      <div className="app-tile__foot">
        {badge ? <span className={`app-chip app-chip--${badge.tone}`}>{t(badge.key)}</span> : <span />}
        {surfaceCanLaunch ? (
          <button type="button" className={state === 'running' || live ? 'app-tile__btn app-tile__btn--primary' : 'app-tile__btn'} disabled={busy !== null || !!app.orphan} title={app.orphan ? t('apps.orphan') : undefined} onClick={() => void run('launch')}>
            {busy === 'launch' ? t('apps.opening') : live ? t('apps.focus') : t('store.open')}
          </button>
        ) : onPhone ? (
          <button type="button" className="app-tile__btn app-tile__btn--primary" disabled={phone.busy} onClick={() => { if (glass?.asleep) glass.onAsleep(); else void phone.open(); }} data-testid="app-phone-open">
            {phone.busy ? t('apps.opening') : t('apps.phone.open')}
          </button>
        ) : <span className="app-card__mac-only">{t('apps.macOnly')}</span>}
      </div>
      {/* Its data is not decided yet (app-veri-ortak K9): said here on its own tile, never as a row above the shelves. */}
      <AppDataTileLine app={app} canLaunch={canLaunch} />
      {err && <p className="app-card__note app-card__note--bad">{err}</p>}
      <PhoneOpenProgressLine progress={phone.progress} />
      {phone.err && <p className="app-card__note app-card__note--bad" role="alert">{phone.err}</p>}
    </article>
  );
}

interface OwnStore { tagline: string | null; category: string | null; about: string | null; whatsNew: StoreEntry[]; shots: Array<{ alt: string; src: string }>; can: CanLine[] }

/**
 * An app's own page: the same store page an installer sees, with Open and the rare actions
 * (share, settings, updates, my own copy, uninstall) and every note the old card carried.
 */
export function AppPage({ app, vault, canLaunch: surfaceCanLaunch, initialSheet = null, onClose, onChanged }: { app: AppRow; vault: string; canLaunch: boolean; initialSheet?: ShareOpen; onClose: () => void; onChanged: () => void }) {
  // An orphan's sheet shows its facts, where it lives and why: no button that sends a request.
  const canLaunch = surfaceCanLaunch && !app.orphan;
  const api = useApi();
  // `vault` is the APP's project (its requests, icon, cache keys); a hand-off to Claude starts in
  // the window's own chat with the window's project (its prompt token is minted and redeemed there).
  const { bus, vault: windowVault } = useVault();
  const here = windowVault ?? vault;
  const { t } = useI18n();
  const ts = useShareT();
  // A sheet asked for with the page opens one commit AFTER it: mounted together, the child's
  // portal lands under the page's and the page takes focus and Esc (React mounts children first).
  const [sheet, setSheet] = useState<ShareOpen>(null);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { if (initialSheet) setSheet(initialSheet); }, []);
  const installed = app.origin === 'installed';
  const following = installed && !!app.source;
  const state = stateOf(app);
  const live = (app.windows ?? 0) > 0;
  const { busy, err, setErr, run } = useRun(app.slug, onChanged);
  const phone = usePhoneOpen(app.hash);
  const onPhone = canOpenOnPhone(app, isMacPhoneSurface());
  const [undoing, setUndoing] = useState(false);
  const store = useQuery({ queryKey: ['app-store', vault, app.slug], queryFn: () => api.get<OwnStore>(`/apps/${encodeURIComponent(app.slug)}/store`), staleTime: 10_000, enabled: canLaunch });
  const s = store.data;

  const undoUpdate = async () => {
    if (undoing) return;
    setErr(null); setUndoing(true);
    try { await api.ownerPost(`/apps/${encodeURIComponent(app.slug)}/update/undo`, {}); onChanged(); } catch (e) { setErr((e as Error).message); } finally { setUndoing(false); }
  };
  // "Let Claude set it up" (K6): a new chat named for the app, one line; the steps are `apps job`.
  const [settingUp, setSettingUp] = useState(false);
  const settingsToClaude = async () => {
    if (settingUp) return;
    setSettingUp(true); setErr(null);
    try {
      if (await handOff(bus, here, ts('handoff.settingsTab', { name: app.name }), settingsPrompt(app.slug, ts, { app: app.vault, window: here }))) onClose();
      else setErr(t('store.publish.missed'));
    } catch (e) { setErr((e as Error).message); } finally { setSettingUp(false); }
  };
  // Its error stands under Manage, beside the switch the owner just used.
  const [manageErr, setManageErr] = useState<string | null>(null);
  // The band's own error: it stands under the band's button, where the owner clicked.
  const [bandErr, setBandErr] = useState<string | null>(null);
  /**
   * Share (Publish) hands the publish to Claude (owner 2026-11-06): no form. The click opens the
   * one-hour grant for this app, then a develop chat on screen gets the prompt that has Claude
   * clean, write the store page, run the gate and publish with the CLI. With the Super Agent on
   * (owner 2026-11-13, paylas-prompt) the job goes to the Super, which runs it as one child he
   * sees on its stage; a Window tab he never looks at started it unseen, once per press. Never
   * the Super's composer itself. `update`: the band's "Publish the update"; its error shows in the band.
   */
  const [handing, setHanding] = useState(false);
  const [topErr, setTopErr] = useState<string | null>(null);
  const handToClaude = async (visibility: 'private' | 'public', update = false, top = false) => {
    if (handing) return;
    const fail = update ? setBandErr : top ? setTopErr : setManageErr;
    // Public is for good: the owner's own yes, one line, before anything is handed over. A new
    // version of an app that is already public asks nothing: it changes no one's access.
    if (visibility === 'public' && !(update && app.publish?.public) && !(await confirmAction({ title: ts('share.public.confirmTitle', { name: app.name }), body: t('share.public.confirmBody'), confirmLabel: t('share.card.sharePublic') }))) return;
    setBandErr(null); setManageErr(null); setTopErr(null); setHanding(true);
    try {
      const g = await api.ownerPost<{ grant: string; visibility: 'private' | 'public' }>(`/apps/${encodeURIComponent(app.slug)}/publish/grant`, { visibility });
      // With the Super on, the job is the Super's (publishHandoff.ts): he works on its screen.
      // Otherwise (K6) a chat of its own, named for the job, sent and on screen, never a prefill
      // into whatever chat is open; a publish of this app still running there is shown again
      // (`reuse`), never a second one.
      const route = routePublish({ slug: app.slug, name: app.name, grant: g.grant, visibility: g.visibility, published: app.publish ?? null, update: update && !!app.publish, project: app.vault && app.vault !== here ? app.vault : null }, {
        superOn: !!readSuperPresence(bus)?.on,
        say: ts,
        sendToSuper: (text) => sendFromPage(bus, text),
        showSuper: () => openSuperFromPage(bus),
        toChat: (line) => {
          void handOff(bus, here, ts('handoff.publishTab', { name: app.name }), line, { reuse: true }).then((ok) => {
            setHanding(false);
            if (ok) onClose(); else fail(t('store.publish.missed'));
          });
        },
      });
      if (route.to === 'super') { setHanding(false); onClose(); }
      else if (route.to === 'refused') { setHanding(false); fail(t(`whiteboard.field.${route.reason}`)); }
    } catch (e) { setHanding(false); fail((e as Error).message); }
  };
  const toggleAuto = async (on: boolean) => {
    setManageErr(null);
    try { await api.ownerPost(`/apps/${encodeURIComponent(app.slug)}/auto-update`, { enabled: on }); onChanged(); } catch (e) { setManageErr((e as Error).message); }
  };

  const by = following ? ts('store.by', { who: app.source!.owner })
    : app.provenance ? ts('share.card.ownCopy', { repo: app.provenance.fullName })
    : t('store.byYou');
  const top = s?.whatsNew[0];
  const facts = [
    app.tools && app.tools.count > 0
      ? { value: String(app.tools.count), label: t(app.tools.count === 1 ? 'apps.tools.count.one' : 'apps.tools.count').replace('{n}', '').trim() }
      : { value: String(app.actions?.length ?? 0), label: t((app.actions?.length ?? 0) === 1 ? 'store.fact.action' : 'store.fact.actions') },
    { value: String(app.schedules?.length ?? 0), label: t((app.schedules?.length ?? 0) === 1 ? 'store.fact.schedule' : 'store.fact.schedules') },
    { value: app.agent ?? t('apps.noAgent'), label: t('apps.agent') },
    { value: app.projectName, label: t('store.fact.project') },
    ...(top ? [{ value: `v${top.version}`, label: shortDate(top.date) || t('store.version.label') }] : []),
  ];

  return (
    <Sheet page title={app.name} onClose={onClose}>
      <ProductTop
        icon={appIconSrc(app, vault, canLaunch)}
        name={app.name}
        slug={app.slug}
        running={state === 'running'}
        by={<>{by} · <span className={`app-card__state--${STATE_TONE[state] ?? 'idle'}`}>{t(`apps.state.${state}`)}{live ? ` · ${t('apps.windowOpen')}` : ''}</span></>}
        tagline={s?.tagline}
        actions={canLaunch ? (
          <>
            <button type="button" className="app-card__launch pp-btn-lg" disabled={busy !== null} onClick={() => void run('launch')}>{busy === 'launch' ? t('apps.opening') : live ? t('apps.focus') : t('store.open')}</button>
            {app.hasBackend && state !== 'stopped' && state !== 'idle' && <button type="button" className="app-card__stop" disabled={busy !== null} onClick={() => void run('stop')}>{t('apps.stop')}</button>}
            {/* Share sits beside Open (K7): an own app not shared yet. A shared one says so below. */}
            {!following && !app.publish && <button type="button" className="app-card__stop" disabled={handing} onClick={() => void handToClaude('private', false, true)}>{t('share.card.share')}</button>}
            {/* Live link (tunel-paylasim): a temporary door to the app running on this Mac, not a copy. */}
            {!isMacPhoneSurface() && (
              <LiveShareButton kind="app" vault={vault} slug={app.slug} name={app.name} agent={app.agent ?? null} stopped={!!app.stoppedByOwner} initialOpen={sheet === 'live'}
                settingsLine={s?.can.find((c) => c.kind === 'settings')?.text ?? null} />
            )}
            {/* Phone widget (telefon-widget D7): only an App that declares one, only on this Mac's own window. */}
            {!isMacPhoneSurface() && app.widget && <button type="button" className="app-card__stop" onClick={() => setSheet('widget')}>{(app.widgets ?? 1) > 1 ? t('widget.open').replace('{n}', String(app.widgets)) : t('widget.open.one')}</button>}
            {s?.category && <span className="app-chip">{s.category}</span>}
          </>
        ) : onPhone ? (
          <button type="button" className="app-card__launch pp-btn-lg" disabled={phone.busy} onClick={() => void phone.open()} data-testid="app-phone-open">
            {phone.busy ? t('apps.opening') : t('apps.phone.open')}
          </button>
        ) : <span className="app-card__mac-only">{t(app.orphan ? 'apps.orphan' : 'apps.macOnly')}</span>}
      />
      <FactStrip facts={facts} />
      <div className="pp-notes-block">
        <PhoneOpenProgressLine progress={phone.progress} />
        {phone.err && <p className="app-card__note app-card__note--bad" role="alert">{phone.err}</p>}
        {canLaunch && !following && app.publish && <SharedWith app={app} vault={vault} />}
        {topErr && <p className="app-card__note app-card__note--bad" role="alert">{topErr}</p>}
        <AppDataLine app={app} canLaunch={canLaunch} onChanged={onChanged} />
        {!following && app.publish && app.unpublished && canLaunch && (
          <div className="app-card__note app-card__note--accent app-card__mcp">
            <span>{t('share.card.unpublished')}</span>
            <button type="button" className="app-card__stop" disabled={handing} onClick={() => void handToClaude(app.publish!.public ? 'public' : 'private', true)}>{t('share.card.publishUpdate')}</button>
          </div>
        )}
        {/* Only while the band stands: once the publish went, its old failure is not news. */}
        {bandErr && !following && app.publish && app.unpublished && <p className="app-card__note app-card__note--bad" role="alert">{bandErr}</p>}
        {following && app.source!.available && (
          <div className="app-card__note app-card__note--accent app-card__mcp">
            <span>{t('share.card.updateReady')}</span>
            {canLaunch && <button type="button" className="app-card__stop" onClick={() => setSheet('update')}>{t('share.card.update')}</button>}
          </div>
        )}
        {following && app.source!.lastUpdate && (
          <div className={`app-card__mcp ${app.source!.lastUpdate.depsFailed ? 'app-card__note app-card__note--bad' : 'app-card__origin'}`}>
            <span>
              {ts(app.source!.lastUpdate.auto ? 'share.card.updatedAuto' : 'share.card.updated', { when: when(app.source!.lastUpdate.at) })}
              {app.source!.lastUpdate.depsFailed ? ` ${ts('share.card.depsFailed', { why: app.source!.lastUpdate.depsFailed })}` : ''}
            </span>
            {canLaunch && <button type="button" className="share-link" disabled={undoing} onClick={() => void undoUpdate()}>{t('share.update.undo')}</button>}
          </div>
        )}
        {following && app.source!.problem && <p className="app-card__note app-card__note--warn">{t(`share.card.problem.${app.source!.problem}`)}</p>}
        {(app.configMissing?.length ?? 0) > 0 && (
          // The app waits for its settings: say which, and hand them to Claude (app-kurulum-claude).
          <div className="app-card__note app-card__note--warn app-card__mcp">
            <span>{app.configMissingLabels?.length ? ts('share.card.settingsWaiting', { fields: app.configMissingLabels.join(', ') }) : t('share.card.settingsNeeded')}</span>
            {canLaunch && <button type="button" className="app-card__stop" disabled={settingUp} onClick={() => void settingsToClaude()}>{t('share.card.handToClaude')}</button>}
            {canLaunch && <button type="button" className="app-card__stop" onClick={() => setSheet('config')}>{t('share.card.settings')}</button>}
          </div>
        )}
        {(app.mcp ?? []).filter((m) => m.state !== 'ok').map((m) => (
          <div key={m.name} className="app-card__note app-card__note--warn app-card__mcp">
            <span>MCP <strong>{m.name}</strong>: {t(`apps.mcp.${m.state}`)}{m.message ? ` (${m.message})` : ''}</span>
            {(m.state === 'needs_owner_ok' || m.state === 'changed') && canLaunch && (
              <button type="button" className="app-card__stop" onClick={async () => {
                try { await api.post(`/apps/${encodeURIComponent(app.slug)}/mcp-request`, { server: m.name }); onChanged(); }
                catch (e) { setErr((e as Error).message); }
              }}>{t('apps.mcp.ask')}</button>
            )}
          </div>
        ))}
        {app.tools && app.tools.audit === 'drift' && (
          <p className="app-card__note app-card__note--warn"><span aria-hidden="true">⚠ </span>{t('apps.tools.drift')}{app.tools.missing.length > 0 && `: ${app.tools.missing.join(', ')}`}</p>
        )}
        {app.tools && app.tools.count > 0 && app.tools.change > 0 && (
          <p className="app-card__muted">{t(app.tools.change === 1 ? 'apps.tools.change.one' : 'apps.tools.change').replace('{n}', String(app.tools.change))}</p>
        )}
        {app.tools && app.tools.audit === 'unaudited' &&<p className="app-card__muted">{t('apps.tools.unaudited')}</p>}
        {app.agentState === 'needs_approval' && <p className="app-card__note app-card__note--warn">{t('apps.agentNeedsApproval')}</p>}
        {app.agentState === 'missing' && <p className="app-card__note app-card__note--warn">{t('apps.agentMissing')}</p>}
        {app.iconIssue && <p className="app-card__note app-card__note--warn">{t(`apps.icon.${app.iconIssue.code}`)}</p>}
        {canLaunch && !installed && app.iconPlaceholder && (
          <div className="app-card__note app-card__note--warn app-card__mcp">
            <span>{t('store.icon.placeholder')}</span>
            <button type="button" className="app-card__stop" onClick={() => { onClose(); askAgent(bus, ts('store.ask.icon', { slug: appWords(app.slug, app.vault, here) }), { fallback: { vault: here, title: app.name } }); }}>{t('store.ask')}</button>
          </div>
        )}
        {app.unguarded && <p className="app-card__note app-card__note--warn">{t('apps.unguarded')}</p>}
        {app.portFallback && <p className="app-card__note app-card__note--warn">{t('apps.portFallback')}</p>}
        {state === 'error' && app.lastError && (
          <div className="app-card__note app-card__note--bad app-card__mcp">
            <span>{app.lastError}</span>
            {canLaunch && <button type="button" className="app-card__stop" onClick={() => { onClose(); askAgent(bus, ts('store.ask.startFailed', { slug: appWords(app.slug, app.vault, here), error: app.lastError! }), { fallback: { vault: here, title: app.name } }); }}>{t('store.ask')}</button>}
          </div>
        )}
        {err && <p className="app-card__note app-card__note--bad">{err}</p>}
      </div>
      <Shots shots={s?.shots ?? []} />
      <About text={s?.about} />
      <CanList lines={s?.can ?? []} extra={(app.schedules?.length ?? 0) > 0 ? (
        <ul className="app-card__list pp-runs">
          {app.schedules!.map((sc) => (
            <li key={sc.id}>
              <span className="app-card__list-name">{sc.id}</span>
              <span className="app-card__list-meta">
                {!sc.enabled ? t('apps.schedule.off') : `${t('apps.schedule.next')} ${when(sc.next)}`}
                {' · '}
                {sc.last ? `${t('apps.schedule.last')} ${when(sc.last.at)} (${sc.last.code === 'app_stopped' ? t('apps.schedule.skippedStopped') : sc.last.status})` : t('apps.schedule.never')}
              </span>
            </li>
          ))}
        </ul>
      ) : undefined} />
      <WhatsNew entry={top} />
      <WhereItLives app={app} canLaunch={canLaunch} />
      {canLaunch && (
        <section className="pp-sec" aria-label={t('store.manage')}>
          <h3>{t('store.manage')}</h3>
          {following && !app.source!.public && (
            <label className="share-link share-link--check"><input type="checkbox" checked={app.source!.autoUpdate} onChange={(e) => void toggleAuto(e.target.checked)} /> {t('share.card.autoUpdate')}</label>
          )}
          <div className="app-card__share">
            {(!installed || !following) && !app.publish?.public && <button type="button" className="share-link" disabled={handing} onClick={() => void handToClaude('public')}>{t('share.card.sharePublic')}</button>}
            {/* Every app has Settings now: the owner's own logo is one of them. */}
            <button type="button" className="share-link" onClick={() => setSheet('config')}>{t('share.card.settings')}</button>
            {following && <button type="button" className="share-link" onClick={() => setSheet('update')}>{t('share.card.checkUpdate')}</button>}
            {following && <button type="button" className="share-link" onClick={() => setSheet('detach')}>{t('share.card.makeOwn')}</button>}
            {installed && <button type="button" className="share-link" onClick={() => setSheet('uninstall')}>{t('share.card.uninstall')}</button>}
          </div>
          {manageErr && <p className="app-card__note app-card__note--bad" role="alert">{manageErr}</p>}
        </section>
      )}
      {sheet === 'widget' && <WidgetSheet slug={app.slug} name={app.name} onClose={() => setSheet(null)} />}
      {sheet === 'config' && <ConfigSheet slug={app.slug} name={app.name} iconSrc={appIconSrc(app, vault, canLaunch)} onClose={() => setSheet(null)} onDone={onChanged} />}
      {sheet === 'update' && <UpdateSheet slug={app.slug} name={app.name} from={app.source?.fullName ?? ''} onClose={() => setSheet(null)} onDone={() => { onChanged(); void store.refetch(); }} onDetach={() => setSheet('detach')} />}
      {(sheet === 'detach' || sheet === 'uninstall') && <ConfirmSheet kind={sheet} slug={app.slug} name={app.name} onClose={() => setSheet(null)} onDone={() => { onChanged(); if (sheet === 'uninstall') onClose(); }} />}
    </Sheet>
  );
}

/**
 * Where an app lives (apps-tek-yer C3): its data, chats and schedules in one project, its code
 * in its folder beside that project, and it opens from every project on this Mac.
 */
function WhereItLives({ app, canLaunch }: { app: AppRow; canLaunch: boolean }) {
  const api = useApi();
  const { t } = useI18n();
  const [err, setErr] = useState<string | null>(null);
  return (
    <section className="pp-sec app-where" aria-label={t('apps.where.title')}>
      <h3>{t('apps.where.title')}</h3>
      <dl className="app-where__list">
        <div className="app-where__row"><dt>{t('apps.where.data')}</dt><dd>{app.projectName}</dd></div>
        {app.root && (
          <div className="app-where__row">
            <dt>{t('apps.where.code')}</dt>
            <dd>
              <code className="app-where__path">{app.root}</code>
              {canLaunch && <button type="button" className="share-link" onClick={() => { setErr(null); void revealPath(api, app.root!, 'reveal').then(setErr); }}>{t('apps.where.show')}</button>}
            </dd>
          </div>
        )}
        {!app.orphan && <div className="app-where__row"><dt>{t('apps.where.opens')}</dt><dd>{t('apps.where.every')}</dd></div>}
      </dl>
      {err && <p className="app-card__note app-card__note--bad" role="alert">{err}</p>}
    </section>
  );
}

/** Mac setup a schedule or a banner needs: one line on top of the page, never on every tile. */
export function SetupLine({ setup, apps, onChanged }: { setup?: { scheduler: boolean; notifications: boolean }; apps: AppRow[]; onChanged: () => void }) {
  const api = useApi();
  const { t } = useI18n();
  const [notes, setNotes] = useState<string[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (!setup || !apps.length) return null;
  const needScheduler = !setup.scheduler && apps.some((a) => (a.schedules?.length ?? 0) > 0);
  const needNotify = !setup.notifications;
  if (!needScheduler && !needNotify && !notes.length && !err) return null;
  const install = async () => {
    setBusy(true); setErr(null); setNotes([]);
    try { const r = await api.post<{ warnings?: string[] }>('/automations/dispatcher/install', {}); setNotes(r.warnings ?? []); onChanged(); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <div className="apps-setup" role="note">
      {(needScheduler || needNotify) && (
        <div className="apps-setup__row">
          <span>{needScheduler && needNotify ? t('store.setup.both') : needScheduler ? t('apps.setup.scheduler') : t('apps.setup.notifications')}</span>
          <button type="button" className="app-card__stop" disabled={busy} onClick={() => void install()}>{needScheduler ? t('apps.setup.install') : t('apps.setup.turnOn')}</button>
        </div>
      )}
      {notes.map((n) => <p key={n} className="app-card__note app-card__note--warn">{n}</p>)}
      {err && <p className="app-card__note app-card__note--bad">{err}</p>}
    </div>
  );
}

interface SharePeople { published: boolean; fullName?: string; public?: boolean; people?: string[]; pending?: string[]; problem?: string }

/**
 * Who has my published app (K7): "Shared with: ali-kaya, ayse-demir (invited)", one host read when
 * the page opens. Copy the invite message (plain text built here, no link) and add one more person
 * to the version already out, with no new publish. A public app has no list: anyone with the link.
 */
function SharedWith({ app, vault }: { app: AppRow; vault: string }) {
  const api = useApi();
  const ts = useShareT();
  const key = ['app-share-people', vault, app.slug];
  const q = useQuery({ queryKey: key, queryFn: () => api.get<SharePeople>(`/apps/${encodeURIComponent(app.slug)}/share/people`), staleTime: 30_000, retry: false });
  const [copied, setCopied] = useState(false);
  const [adding, setAdding] = useState(false);
  const [login, setLogin] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  if (app.publish?.public) return <p className="app-card__muted pp-shared">{ts('share.card.sharedPublicLine')}</p>;
  const d = q.data;
  const names = [...(d?.people ?? []), ...(d?.pending ?? []).map((p) => ts('share.card.invitePending', { who: p }))];
  const copy = async () => {
    const ok = await copyPreservingUnicode(ts('share.card.inviteText', { name: app.name }));
    setCopied(ok);
    if (ok) window.setTimeout(() => setCopied(false), 2000);
  };
  const invite = async (e: FormEvent) => {
    e.preventDefault();
    const who = login.trim().replace(/^@/, '');
    if (!who || busy) return;
    setBusy(true); setErr(null); setDone(null);
    try {
      await api.ownerPost(`/apps/${encodeURIComponent(app.slug)}/share/invite`, { login: who });
      setDone(ts('share.card.added', { who })); setLogin(''); setAdding(false);
      void q.refetch();
    } catch (x) { setErr((x as Error).message); } finally { setBusy(false); }
  };
  return (
    <div className="pp-shared">
      <p className="pp-shared__who">
        {q.isLoading ? ts('share.checking') : d?.problem ? ts('share.card.peopleProblem', { why: d.problem }) : names.length ? ts('share.card.sharedWith', { who: names.join(', ') }) : ts('share.card.sharedNobody')}
      </p>
      <div className="pp-shared__acts">
        <button type="button" className="app-card__stop" onClick={() => void copy()}>{copied ? ts('share.card.copied') : ts('share.card.copyInvite')}</button>
        {!adding && <button type="button" className="share-link" onClick={() => { setAdding(true); setDone(null); }}>{ts('share.card.addPerson')}</button>}
      </div>
      {adding && (
        <form className="share-row pp-shared__add" onSubmit={(e) => void invite(e)}>
          <label className="share-field share-field--grow">
            <span>{ts('share.card.addPersonLabel')}</span>
            <input value={login} onChange={(e) => setLogin(e.target.value)} autoComplete="off" autoFocus placeholder="ali-kaya" />
          </label>
          <button type="submit" className="app-card__stop" disabled={busy || !login.trim()}>{ts('share.card.addPersonGo')}</button>
          <button type="button" className="share-link" onClick={() => { setAdding(false); setErr(null); }}>{ts('share.cancel')}</button>
        </form>
      )}
      {done && <p className="app-card__muted" role="status">{done}</p>}
      {err && <p className="app-card__note app-card__note--bad" role="alert">{err}</p>}
    </div>
  );
}
