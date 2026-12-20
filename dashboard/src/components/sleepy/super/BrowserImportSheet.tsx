import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { useI18n } from '../../../context/I18nContext';
import { useApi } from '../../../context/VaultContext';
import { tr } from '../../../lib/assignToAgent';
import { isDesktop } from '../../../lib/desktop';
import { GLOBAL_TEAM_VAULT } from '../../../lib/openAgents';
import { trapTab } from '../../aiteam/focusTrap';
import './BrowserImportSheet.css';

/**
 * "Girişleri al" (plan chrome-cookie-aktar, the approved drawing maket-a): the owner picks sites
 * in his own Chrome and their logins go into the browser this Browser tab shows.
 *
 * The page never sees a key or a cookie value: it lists sources and sites by NAME through the
 * owner routes, then calls the shell command `browser_import`, which reads the Keychain, decrypts
 * the named sites' rows and posts them itself; the page receives only the answer.
 */

export type ImportTarget = { kind: 'super' } | { kind: 'chat'; chat: string };

export interface SourceProfile { dir: string; name: string; account?: string }
export interface Source { id: string; name: string; profiles: SourceProfile[]; lastUsed?: string }
export interface Site { site: string; cookies: number; lastUsed: number; openHere?: boolean; imported?: string }
export interface Imported { site: string; from: string; at: string; count: number }
export interface Identity { kind: 'super' | 'project' | 'member'; name?: string; scope?: 'global' | 'project' }
interface TargetState { ok?: boolean; live?: boolean; mode?: string | null; reason?: string; identity?: Identity | null; imported?: Imported[] }

type Answer = { ok: true; imported: Array<{ site: string; count: number }>; skipped: number; reloaded: boolean } | { ok: false; reason: string; site?: string; hint?: string };

export type Phase =
  | { kind: 'loading' }
  | { kind: 'pick' }
  | { kind: 'wait' }
  | { kind: 'done'; answer: Extract<Answer, { ok: true }> }
  | { kind: 'fail'; reason: string; site?: string };

/** The Assistant window's hidden vault (`components/assistant/Notch.tsx`, not imported: the notch is large). */
const ASSISTANT_VAULT = '__assistant__';

/**
 * The button is drawn only in the Mac app's own project windows (D13, A1): never the Assistant
 * window (`/?assistant=1` on the vault `__assistant__`, the signals App.tsx reads), whose window
 * the shell refuses anyway, never the Global team home.
 */
export function browserImportAvailable(vault: string | null | undefined): boolean {
  if (!isDesktop()) return false;
  if (!/Mac/i.test(navigator.platform || navigator.userAgent)) return false;
  if (!vault || vault === GLOBAL_TEAM_VAULT || vault === ASSISTANT_VAULT) return false;
  try {
    if (new URLSearchParams(window.location.search ?? '').get('assistant') === '1') return false;
  } catch { return false; }
  return true;
}

/** The shell command; the only way an import starts (an agent has no route to it). */
async function shellImport(args: { vault: string; source: string; profile: string; target: ImportTarget; sites: string[] }): Promise<Answer> {
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    const r = await invoke<Answer>('browser_import', args);
    return r && typeof r === 'object' ? r : { ok: false, reason: 'read_failed' };
  } catch {
    return { ok: false, reason: 'read_failed' };
  }
}

function hostSite(url: string | null | undefined, sites: Site[]): string | null {
  if (!url) return null;
  let host = '';
  try { host = new URL(url).hostname; } catch { return null; }
  const hit = sites.find((s) => host === s.site || host.endsWith(`.${s.site}`));
  return hit ? hit.site : null;
}

function targetQuery(target: ImportTarget): string {
  return target.kind === 'super' ? 'target=super' : `chat=${encodeURIComponent(target.chat)}`;
}

export function BrowserImportSheet({ vault, target, shownUrl, onClose }: {
  vault: string;
  target: ImportTarget;
  /** The shown tab's address: its site comes first and ticked. */
  shownUrl?: string | null;
  onClose: () => void;
}) {
  const api = useApi();
  const [phase, setPhase] = useState<Phase>({ kind: 'loading' });
  const [sources, setSources] = useState<Source[]>([]);
  const [source, setSource] = useState('');
  const [profile, setProfile] = useState('');
  const [sites, setSites] = useState<Site[] | null>(null);
  const [sitesReason, setSitesReason] = useState<string | null>(null);
  const [imported, setImported] = useState<Imported[]>([]);
  const [identity, setIdentity] = useState<Identity | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [query, setQuery] = useState('');
  const [removing, setRemoving] = useState<string | null>(null);
  const [removeFail, setRemoveFail] = useState<{ site: string; reason: string } | null>(null);
  // Read when a profile's list arrives, never a dependency: the tab may navigate while he picks.
  const shownRef = useRef(shownUrl);
  shownRef.current = shownUrl;

  // Sources and whose browser, once.
  useEffect(() => {
    let off = false;
    void (async () => {
      try {
        const [s, st] = await Promise.all([
          api.ownerGet<{ sources?: Source[] }>('/browser-import/sources'),
          api.ownerGet<TargetState>(`/browser-import/state?${targetQuery(target)}`),
        ]);
        if (off) return;
        const list = Array.isArray(s?.sources) ? s.sources : [];
        setSources(list);
        setIdentity(st?.identity ?? null);
        setImported(Array.isArray(st?.imported) ? st.imported : []);
        if (target.kind === 'chat' && st?.reason === 'temp_browser') { setPhase({ kind: 'fail', reason: 'temp_browser' }); return; }
        if (list.length === 0) { setPhase({ kind: 'fail', reason: 'no_source' }); return; }
        const first = list.find((x) => x.id === 'chrome') ?? list[0];
        setSource(first.id);
        setProfile(first.lastUsed ?? first.profiles[0]?.dir ?? '');
        setPhase({ kind: 'pick' });
      } catch {
        if (!off) setPhase({ kind: 'fail', reason: 'read_failed' });
      }
    })();
    return () => { off = true; };
  }, [api, target]);

  // The chosen profile's sites.
  useEffect(() => {
    if (!source || !profile) return;
    let off = false;
    setSites(null);
    setSitesReason(null);
    void (async () => {
      try {
        const r = await api.ownerPost<{ ok?: boolean; sites?: Site[]; imported?: Imported[]; reason?: string }>('/browser-import/sites', { source, profile, target });
        if (off) return;
        if (!r?.ok) { setSites([]); setSitesReason(r?.reason ?? 'read_failed'); return; }
        const list = Array.isArray(r.sites) ? r.sites : [];
        setSites(list);
        if (Array.isArray(r.imported)) setImported(r.imported);
        const here = hostSite(shownRef.current, list);
        setPicked(new Set(here ? [here] : []));
      } catch {
        if (!off) { setSites([]); setSitesReason('read_failed'); }
      }
    })();
    return () => { off = true; };
  }, [api, source, profile, target]);

  const toggle = (site: string) => setPicked((p) => { const n = new Set(p); if (n.has(site)) n.delete(site); else n.add(site); return n; });

  const start = useCallback(async () => {
    if (picked.size === 0 || !source || !profile) return;
    setPhase({ kind: 'wait' });
    const r = await shellImport({ vault, source, profile, target, sites: [...picked] });
    if (r.ok) {
      setPhase({ kind: 'done', answer: r });
      try {
        const st = await api.ownerGet<TargetState>(`/browser-import/state?${targetQuery(target)}`);
        if (Array.isArray(st?.imported)) setImported(st.imported);
      } catch { /* the list stays */ }
    } else {
      setPhase({ kind: 'fail', reason: r.reason, site: r.site });
      try {
        const st = await api.ownerGet<TargetState>(`/browser-import/state?${targetQuery(target)}`);
        if (Array.isArray(st?.imported)) setImported(st.imported);
      } catch { /* the list stays */ }
    }
  }, [api, picked, profile, source, target, vault]);

  const remove = useCallback(async (site: string) => {
    setRemoving(site);
    setRemoveFail(null);
    try {
      const r = await api.ownerPost<{ ok?: boolean; reason?: string }>('/browser-import/remove', { target, site });
      if (r?.ok) setImported((list) => list.filter((e) => e.site !== site));
      else setRemoveFail({ site, reason: r?.reason ?? 'write_failed' });
    } catch {
      setRemoveFail({ site, reason: 'write_failed' });
    }
    setRemoving(null);
  }, [api, target]);

  return (
    <BrowserImportView phase={phase} sources={sources} source={source} profile={profile} sites={sites} sitesReason={sitesReason}
      imported={imported} identity={identity} picked={picked} query={query} removing={removing} removeFail={removeFail} shownUrl={shownUrl}
      onClose={onClose} onQuery={setQuery} onToggle={toggle} onStart={() => { void start(); }} onRemove={(site) => { void remove(site); }}
      onRetry={() => setPhase({ kind: 'pick' })}
      onSource={(id) => { const x = sources.find((y) => y.id === id); setSource(id); setProfile(x?.lastUsed ?? x?.profiles[0]?.dir ?? ''); }}
      onProfile={setProfile} />
  );
}

/**
 * Everything the sheet draws, from plain props (so each drawn state of maket-a can be rendered
 * and checked on its own). No key or cookie value is ever among them: only names and counts.
 */
export function BrowserImportView({ phase, sources, source, profile, sites, sitesReason, imported, identity, picked, query, removing, removeFail = null, shownUrl,
  onClose, onQuery, onToggle, onStart, onRemove, onRetry, onSource, onProfile }: {
  phase: Phase;
  sources: Source[];
  source: string;
  profile: string;
  sites: Site[] | null;
  sitesReason: string | null;
  imported: Imported[];
  identity: Identity | null;
  picked: ReadonlySet<string>;
  query: string;
  removing: string | null;
  /** The last Remove that did not go through, and why. */
  removeFail?: { site: string; reason: string } | null;
  shownUrl?: string | null;
  onClose: () => void;
  onQuery: (q: string) => void;
  onToggle: (site: string) => void;
  onStart: () => void;
  onRemove: (site: string) => void;
  onRetry: () => void;
  onSource: (id: string) => void;
  onProfile: (dir: string) => void;
}) {
  const { t, locale } = useI18n();
  const sheetRef = useRef<HTMLDivElement>(null);
  // Focus stays in the sheet as its phase changes (a pressed button may be gone): Escape and Tab keep working.
  useEffect(() => {
    const el = sheetRef.current;
    if (el && !el.contains(document.activeElement)) el.focus();
  }, [phase.kind]);
  const when = useMemo(() => {
    const rel = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' });
    const day = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short' });
    return (ms: number): string => {
      if (!ms) return '';
      const mins = Math.round((Date.now() - ms) / 60_000);
      if (mins < 60) return rel.format(-Math.max(1, mins), 'minute');
      if (mins < 24 * 60) return rel.format(-Math.round(mins / 60), 'hour');
      if (mins < 48 * 60) return rel.format(-1, 'day');
      return day.format(new Date(ms));
    };
  }, [locale]);
  const dayOf = useMemo(() => new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short' }), [locale]);
  const src = sources.find((s) => s.id === source) ?? null;
  const browserName = src?.name ?? 'Chrome';
  const shownHost = useMemo(() => { try { return shownUrl ? new URL(shownUrl).hostname : null; } catch { return null; } }, [shownUrl]);
  const shownMissing = !!shownHost && /^https?:/.test(shownUrl ?? '') && sites !== null && !hostSite(shownUrl, sites);
  const visible = (sites ?? []).filter((s) => !query.trim() || s.site.includes(query.trim().toLowerCase()));

  const title = source === 'chrome' || !src
    ? tr(t, 'browserImport.title', "Logins from your Chrome")
    : tr(t, 'browserImport.titleOther', 'Logins from your {browser}', { browser: src.name });
  const where = identity?.kind === 'super'
    ? tr(t, 'browserImport.toSuper', "Into the Super Agent's browser")
    : identity?.kind === 'member'
      ? tr(t, identity.scope === 'global' ? 'browserImport.toMemberGlobal' : 'browserImport.toMember', identity.scope === 'global' ? "Into {name}'s browser (every project)" : "Into {name}'s browser (this project)", { name: identity.name ?? '' })
      : tr(t, 'browserImport.toProject', "Into Claude's browser (this project's chats and routines)");


  const importedList = imported.length > 0 && (
    <div className="bimport-imported" data-testid="bimport-imported">
      <div className="bimport-label">{tr(t, 'browserImport.importedHere', 'Logins imported into this browser')}</div>
      <ul>
        {imported.map((e) => (
          <li key={e.site}>
            <span className="bimport-imported-site">{e.site}</span>
            <span className="bimport-imported-meta"> · {e.from} · {dayOf.format(new Date(e.at))}</span>
            <button type="button" className="bimport-link" disabled={removing === e.site} onClick={() => onRemove(e.site)}
              title={tr(t, 'browserImport.removeHint', 'Signs this site out of this browser')}>
              {tr(t, 'browserImport.remove', 'Remove')}
            </button>
            {removeFail?.site === e.site && (
              <span className="bimport-remove-fail" role="alert" data-testid="bimport-remove-fail">
                {tr(t, 'browserImport.removeFailed', 'Not removed: {why}', { why: failCopy(removeFail.reason).body })}
              </span>
            )}
          </li>
        ))}
      </ul>
    </div>
  );

  // A declaration (hoisted): the imported list above reads it for a failed Remove.
  function failCopy(reason: string, site?: string): { head: string; body: string; retry: boolean } {
    const s = site ?? '';
    switch (reason) {
      case 'owner_page_only':
      case 'server_gone': return { head: tr(t, 'browserImport.reopen', 'The app has to be reopened'), body: tr(t, 'browserImport.reopenBody', 'Quit dreamcontext (⌘Q), open it again and try once more.'), retry: false };
      case 'busy': return { head: tr(t, 'browserImport.busy', 'Another import is running'), body: tr(t, 'browserImport.busyBody', 'Wait for it to finish, then try again.'), retry: true };
      case 'keychain_denied': return { head: tr(t, 'browserImport.denied', 'Not allowed'), body: tr(t, 'browserImport.deniedBody', 'macOS did not give the key; nothing was imported.'), retry: true };
      case 'keychain_missing': return { head: tr(t, 'browserImport.noKey', 'No key for this browser'), body: tr(t, 'browserImport.noKeyBody', 'This browser keeps no login key on this Mac. You can log in in this tab yourself.'), retry: false };
      case 'no_source': return { head: tr(t, 'browserImport.noBrowser', 'No browser found'), body: tr(t, 'browserImport.noBrowserBody', 'This Mac has no Chrome, Brave, Edge, Arc or Vivaldi. You can log in in this tab yourself.'), retry: false };
      case 'temp_browser': return { head: tr(t, 'browserImport.temp', 'This browser does not keep logins'), body: tr(t, 'browserImport.tempBody', "This chat's browser is temporary; an imported login would be gone when it closes. Open the lasting browser first."), retry: false };
      case 'not_live': return { head: tr(t, 'browserImport.notLive', 'The browser is not running'), body: tr(t, 'browserImport.notLiveBody', 'Usable once Claude opens its browser in this chat.'), retry: false };
      case 'cookie_unusable': return { head: tr(t, 'browserImport.unusable', 'A login could not be imported'), body: tr(t, 'browserImport.unusableBody', 'A login on {site} could not be imported. You can import again without this site.', { site: s }), retry: true };
      case 'import_paused': return { head: tr(t, 'browserImport.paused', 'Importing is paused'), body: tr(t, 'browserImport.pausedBody', 'Importing stopped for this session: something unexpected was seen in the cookie file. Quit and reopen the app to try again.'), retry: false };
      case 'site_not_signed_in': return { head: tr(t, 'browserImport.noLogin', 'No login to import'), body: tr(t, 'browserImport.noLoginBody', 'The chosen sites have no saved login in this profile. Pick another profile; if you just signed in in {browser}, try again in half a minute.', { browser: browserName }), retry: true };
      case 'unsupported_browser': return { head: tr(t, 'browserImport.unsupported', 'This browser version is not supported'), body: tr(t, 'browserImport.unsupportedBody', 'Update the browser, or log in in this tab yourself.'), retry: false };
      case 'no_chrome': return { head: tr(t, 'browserImport.noChrome', 'Google Chrome is needed'), body: tr(t, 'super.browser.noChrome', 'Google Chrome is needed for this browser. Install it, then reopen.'), retry: false };
      default: return { head: tr(t, 'browserImport.failed', 'The import did not finish'), body: tr(t, 'browserImport.failedBody', 'Try again; if it keeps failing, log in in this tab yourself.'), retry: true };
    }
  };

  const onKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    e.stopPropagation();
    if (e.key === 'Escape' && phase.kind !== 'wait') { e.preventDefault(); onClose(); return; }
    if (e.key === 'Tab') trapTab(e, sheetRef.current);
  };

  return (
    <div className="bimport-scrim" data-testid="bimport-sheet" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget && phase.kind !== 'wait') onClose(); }}>
      <div className="bimport-sheet" role="dialog" aria-modal="true" aria-labelledby="bimport-title" data-phase={phase.kind}
        ref={sheetRef} tabIndex={-1} onKeyDown={onKey} aria-live="polite">
        {phase.kind === 'loading' && <p id="bimport-title" className="bimport-muted" data-testid="bimport-loading">{tr(t, 'browserImport.loading', 'Looking for your browsers…')}</p>}

        {phase.kind === 'pick' && (
          <>
            <h2 id="bimport-title" className="bimport-title">{title}</h2>
            <p className="bimport-sub" data-testid="bimport-where">{where}</p>
            <div className="bimport-pickers">
              <label className="bimport-field">
                <span className="bimport-label">{tr(t, 'browserImport.browser', 'Browser')}</span>
                <select value={source} onChange={(e) => onSource(e.target.value)}>
                  {sources.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                </select>
              </label>
              <label className="bimport-field bimport-field--wide">
                <span className="bimport-label">{tr(t, 'browserImport.profile', 'Profile')}</span>
                <select value={profile} onChange={(e) => onProfile(e.target.value)}>
                  {(src?.profiles ?? []).map((p) => <option key={p.dir} value={p.dir}>{p.account ? `${p.name} · ${p.account}` : p.name}</option>)}
                </select>
              </label>
            </div>
            {shownMissing && sites && (
              <div className="bimport-note" data-testid="bimport-no-login">
                <strong>{tr(t, 'browserImport.siteNoLogin', 'No login for {site}', { site: shownHost ?? '' })}</strong>
                <span>{tr(t, 'browserImport.siteNoLoginBody', 'This profile has no saved login for this site. Pick another profile; if you just signed in in {browser}, try again in half a minute.', { browser: browserName })}</span>
              </div>
            )}
            <input className="bimport-search" type="search" value={query} onChange={(e) => onQuery(e.target.value)}
              placeholder={tr(t, 'browserImport.search', 'Search sites')} aria-label={tr(t, 'browserImport.search', 'Search sites')} />
            <ul className="bimport-sites" data-testid="bimport-sites" aria-busy={sites === null}>
              {sites === null && <li className="bimport-muted">{tr(t, 'browserImport.readingSites', 'Reading the sites…')}</li>}
              {sites !== null && visible.length === 0 && (
                <li className="bimport-muted">{sitesReason && sitesReason !== 'site_not_signed_in' ? failCopy(sitesReason).body : tr(t, 'browserImport.noSites', 'No site with a saved login in this profile.')}</li>
              )}
              {visible.map((s) => (
                <li key={s.site}>
                  <label className="bimport-site">
                    <input type="checkbox" checked={picked.has(s.site)} onChange={() => onToggle(s.site)} />
                    <span className="bimport-site-name">{s.site}</span>
                    <span className="bimport-site-meta">
                      {s.openHere ? tr(t, 'browserImport.openHere', 'open in this tab')
                        : s.imported ? tr(t, 'browserImport.importedOn', 'imported {date}', { date: dayOf.format(new Date(s.imported)) })
                          : when(s.lastUsed)}
                    </span>
                  </label>
                </li>
              ))}
            </ul>
            {importedList}
            <div className="bimport-warning" data-testid="bimport-warning">
              {tr(t, 'browserImport.warning', 'Claude can do anything with your account on these sites (it asks before buying, sending or deleting) and can read these logins; a malicious page could trick it. Press Remove when the work is done. The logins stay only on this Mac, in this browser.')}
            </div>
            <div className="bimport-actions">
              <button type="button" className="bimport-btn" onClick={onClose}>{tr(t, 'browserImport.cancel', 'Cancel')}</button>
              <button type="button" className="bimport-btn bimport-btn--primary" data-testid="bimport-go" disabled={picked.size === 0} onClick={onStart}>
                {tr(t, 'browserImport.go', 'Import {n} site(s)', { n: String(picked.size) })}
              </button>
            </div>
            <p className="bimport-foot">{tr(t, 'browserImport.keychainOnce', "macOS will ask once for {browser}'s key.", { browser: browserName })}</p>
          </>
        )}

        {phase.kind === 'wait' && (
          <div data-testid="bimport-wait">
            <h2 id="bimport-title" className="bimport-title">{title}</h2>
            <p className="bimport-waitline"><span className="bimport-spinner" aria-hidden />{tr(t, 'browserImport.allow', 'Allow it in the macOS window that opened…')}</p>
            <p className="bimport-muted">{tr(t, 'browserImport.allowBody', '"dreamcontext wants to use {browser} Safe Storage." "Allow" is for this time; "Always Allow" will not ask again (until the app is updated).', { browser: browserName })}</p>
          </div>
        )}

        {phase.kind === 'done' && (
          <div data-testid="bimport-done">
            <h2 id="bimport-title" className="bimport-title">✓ {tr(t, 'browserImport.doneHead', '{sites} imported', { sites: phase.answer.imported.map((i) => i.site).join(', ') })}</h2>
            <p className="bimport-muted">
              {tr(t, 'browserImport.doneBody', '{n} cookies. {reload}Session logins are kept up to 7 days. If the site asks again, log in once in this tab: some sites do not keep the login in cookies.', {
                n: String(phase.answer.imported.reduce((a, i) => a + i.count, 0)),
                reload: phase.answer.reloaded ? tr(t, 'browserImport.reloaded', 'The page was reloaded, Claude can go on. ') : '',
              })}
              {phase.answer.skipped > 0 && ` ${tr(t, 'browserImport.skipped', '{n} cookies skipped.', { n: String(phase.answer.skipped) })}`}
            </p>
            {importedList}
            <div className="bimport-actions">
              <button type="button" className="bimport-btn bimport-btn--primary" onClick={onClose}>{tr(t, 'browserImport.ok', 'Done')}</button>
            </div>
          </div>
        )}

        {phase.kind === 'fail' && (() => {
          const c = failCopy(phase.reason, phase.site);
          return (
            <div data-testid="bimport-fail" data-reason={phase.reason}>
              <h2 id="bimport-title" className="bimport-title">{c.head}</h2>
              <p className="bimport-muted">{c.body}</p>
              {importedList}
              <div className="bimport-actions">
                <button type="button" className="bimport-btn" onClick={onClose}>{tr(t, 'browserImport.close', 'Close')}</button>
                {c.retry && sources.length > 0 && (
                  <button type="button" className="bimport-btn bimport-btn--primary" onClick={onRetry}>{tr(t, 'browserImport.retry', 'Try again')}</button>
                )}
              </div>
            </div>
          );
        })()}
      </div>
    </div>
  );
}
