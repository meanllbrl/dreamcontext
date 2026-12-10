import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AppApiScope, useApi, useVault, emitInstance } from '../context/VaultContext';
import { ApiClient } from '../api/client';
import { useI18n } from '../context/I18nContext';
import { isDesktop } from '../lib/desktop';
import { isPhoneSurface } from '../lib/phoneSurface';
import { useIsNewShell } from '../lib/uxMode';
import { PageBar } from '../components/layout/PageBar';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useFocusTarget, type FocusTarget } from '../hooks/useFocusTarget';
import { APP_SHARE_FOCUS_PREFIX, APP_SLUG_FOCUS_RE, appFocusAction, usePublishOpenItem } from '../lib/openItem';
import { APP_REPO_RE } from '../components/sleepy/chat/chatActions';
import { AppPage, AppTile, SetupLine, appIconSrc, type AppRow, type ShareOpen } from '../components/apps/AppCard';
import { InstallSheet, SharedApps, TrashList, type SharedList } from '../components/apps/ShareSheets';
import { askAgent } from '../components/apps/askAgent';
import { INSTALL_STATUS_KEY, type InstallStatus } from '../components/apps/InstallFollower';
import { answerInstall, followInstall, installFollowVersion, subscribeInstallFollow, takeInstallOutcomes } from '../components/apps/installFollow';
import { APPS_LIST_KEY, APPS_WAITING_QUERY, type AppsWaiting } from '../hooks/useAppsWaiting';
import { AppDataNotices } from '../components/apps/AppDataNotice';
import { updateCheckDueApps } from '../components/apps/updateCheck';
import { revealPath } from '../lib/reveal';
import { isGitHubReconnectError } from '../hooks/useBrainStatus';
import { GitHubReconnect } from '../components/brain/GitHubReconnect';
import './AppsPage.css';

/**
 * Apps (dreamcontext-apps plan r19; store look app-paylasim-magaza r2; Mac-wide apps-tek-yer): two
 * tabs. My apps holds every app on this Mac, from whichever project's window, on two shelves,
 * "Made by you" and "From others", each tile with its project; Shared Apps is where an
 * app shared with you is found and got. An app is built only by asking an agent (`/apps`), so the
 * empty state has exactly one action: open Chat with `/apps` ready to send.
 */
/** Beside this Mac's apps (plan-veri K5): a teammate's app (its note only) and a removed app's data. */
type AppOther =
  | { kind: 'team-data'; slug: string; title: string; files: number; dataPath: string; knowledgeId: string | null }
  | { kind: 'team-note'; slug: string; title: string; note: string; knowledgeId: string }
  | { kind: 'orphan-data'; slug: string; dataPath: string };

type Tab = 'mine' | 'shared';


export function AppsPage({ focus }: { focus?: FocusTarget } = {}) {
  const api = useApi();
  const { vault, bus } = useVault();
  const { t } = useI18n();
  const newShell = useIsNewShell();
  const qc = useQueryClient();
  // Every app on this Mac, whichever window asks (apps-tek-yer D4): one list, one cache.
  const key = APPS_LIST_KEY;
  const { data, isLoading, error } = useQuery({
    queryKey: key,
    queryFn: () => api.get<{ apps: AppRow[]; others?: AppOther[]; platform?: string; runner?: boolean; macOnly?: boolean; setup?: { scheduler: boolean; notifications: boolean } }>('/apps'),
    // No 3 s timer (C5): the change hub re-reads the list when the project's Apps move; an
    // install in progress keeps its own 1.5 s follow (the install-status query below).
  });
  const canLaunch = isDesktop() && !isPhoneSurface() && !data?.macOnly && (data?.platform ?? 'darwin') === 'darwin';
  const apps = data?.apps ?? [];
  const others = data?.others ?? [];
  const own = apps.filter((a) => a.origin !== 'installed');
  const fromOthers = apps.filter((a) => a.origin === 'installed');
  const openNote = (id: string) => emitInstance(bus, 'dreamcontext-agent-open-page', { page: 'knowledge', id });
  const revealData = (path: string) => { void revealPath(api, path, 'reveal'); };
  const [tab, setTabState] = useState<Tab>('mine');
  // The owner's own pick of a tab wins over "open on Shared" (K1).
  const picked = useRef(false);
  const setTab = (next: Tab) => { picked.current = true; setTabState(next); };
  // Install: `''` = the link sheet, a repo name = an app from Shared Apps.
  const [installRef, setInstallRef] = useState<string | null>(null);
  // A sheet is keyed by the app's hash (two apps may share a slug); a slug (a link, an install
  // that just finished here) names this window's own app first, then the only one of that name.
  const [page, setPage] = useState<{ hash?: string; slug?: string } | null>(null);
  const [pageSheet, setPageSheet] = useState<ShareOpen>(null);
  // Bumped on every open, so asking for the same app's page again (a second Paylaş click in its
  // window) builds it afresh with the sheet asked for.
  const [pageOpens, setPageOpens] = useState(0);
  const bySlug = (slug: string) => apps.find((a) => a.slug === slug && a.vault === vault) ?? apps.find((a) => a.slug === slug) ?? null;
  const openPage = (hash: string, sheet: ShareOpen = null) => { setPageSheet(sheet); setPage({ hash }); setPageOpens((n) => n + 1); };
  const openPageSlug = (slug: string, sheet: ShareOpen = null) => { setPageSheet(sheet); setPage({ slug }); setPageOpens((n) => n + 1); };
  const pageApp = page?.hash ? apps.find((a) => a.hash === page.hash) ?? null : page?.slug ? bySlug(page.slug) : null;
  const refresh = () => void qc.invalidateQueries({ queryKey: key });
  const appsKey = apps.map((a) => `${a.hash}:${a.origin ?? ''}:${a.source ? 'f' : ''}`).join(',');

  // A chat's `app-install` button (app-araclari §5): `install:<owner/name>`. The install sheet
  // opens only for a repo "Shared with you" lists; anything else says who to ask. Never installs.
  // Each outcome says its own truth: only a repo neither shared nor invited is "ask the publisher".
  // `installFailed`: an install he started ended without the app (K8), with its plain reason.
  const [note, setNote] = useState<{ kind: 'notShared' | 'invited' | 'signIn' | 'macOnly' | 'installed' | 'failed' | 'installFailed'; repo: string; why?: string; retry?: string } | null>(null);
  const asked = useRef('');
  // A plain app slug (navigation B, C4: the window's places, an app link): that app's page opens
  // once the list has it; a slug the list does not have leaves the list on screen.
  const [wantSlug, setWantSlug] = useState<{ slug: string; sheet: ShareOpen } | null>(null);
  useEffect(() => {
    if (!wantSlug || !data) return;
    const action = appFocusAction(wantSlug.slug, apps.map((a) => a.slug));
    setWantSlug(null);
    if (action === 'open') openPageSlug(wantSlug.slug, wantSlug.sheet);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wantSlug, data]);
  usePublishOpenItem(bus, 'apps', pageApp ? pageApp.slug : null, pageApp?.name ?? null);
  useFocusTarget(focus, (id) => {
    // `share:<slug>`: the app window's own Paylaş button (app-icinden-paylas), its live-link form open.
    if (id.startsWith(APP_SHARE_FOCUS_PREFIX)) {
      const slug = id.slice(APP_SHARE_FOCUS_PREFIX.length);
      if (APP_SLUG_FOCUS_RE.test(slug) && canLaunch) setWantSlug({ slug, sheet: 'live' });
      return;
    }
    if (!id.startsWith('install:')) { if (APP_SLUG_FOCUS_RE.test(id)) setWantSlug({ slug: id, sheet: null }); return; }
    const repo = id.startsWith('install:') ? id.slice('install:'.length) : '';
    if (!APP_REPO_RE.test(repo)) return;
    asked.current = repo;
    setNote(null);
    if (!isDesktop() || isPhoneSurface()) { setNote({ kind: 'macOnly', repo }); return; }
    const eq = (s: { fullName: string }) => s.fullName.toLowerCase() === repo.toLowerCase();
    void api.get<{ signedIn?: boolean; shared?: Array<{ fullName: string; installed?: string }>; invitations?: Array<{ fullName: string }> }>('/apps/shared').then(
      (l) => {
        if (asked.current !== repo) return;
        if (!l.signedIn) { setNote({ kind: 'signIn', repo }); return; }
        const hit = (l.shared ?? []).find(eq);
        if (hit) { if (hit.installed) setNote({ kind: 'installed', repo }); else setInstallRef(hit.fullName); return; }
        setNote({ kind: (l.invitations ?? []).some(eq) ? 'invited' : 'notShared', repo });
      },
      () => { if (asked.current === repo) setNote({ kind: 'failed', repo }); },
    );
  });

  // Opening Apps checks the installed apps that follow an original, so an update shows on its
  // tile without the owner hunting for it (the server's own sweep runs only every 6 hours).
  // Once per project while the page is open, one app at a time, skipping one checked in the last 10 minutes.
  const checkedOnOpen = useRef<string | null>(null);
  useEffect(() => {
    if (checkedOnOpen.current === 'mac' || !canLaunch || !data) return;
    checkedOnOpen.current = 'mac';
    const due = updateCheckDueApps(data.apps ?? [], Date.now());
    if (!due.length) return;
    void (async () => {
      for (const a of due) {
        try { await new ApiClient(a.vault ?? vault).post(`/apps/${encodeURIComponent(a.slug)}/update/check`, {}); } catch { /* the card's own check says why */ }
      }
      void qc.invalidateQueries({ queryKey: APPS_LIST_KEY });
    })();
  }, [canLaunch, data, qc, vault]);

  // Shared Apps is read once for the tab's count (pending invitations) and the tab itself.
  const sharedKey = ['apps-shared', vault, appsKey];
  // K1: opening Apps asks fresh once (invitations are never cached on the server anyway).
  const freshOnce = useRef(false);
  const shared = useQuery({
    queryKey: sharedKey,
    queryFn: () => {
      const fresh = !freshOnce.current;
      freshOnce.current = true;
      return api.get<SharedList>(fresh ? '/apps/shared?refresh=1' : '/apps/shared');
    },
    enabled: canLaunch,
    staleTime: 60_000,
  });
  const refreshShared = async () => {
    try { qc.setQueryData(sharedKey, await api.get<SharedList>('/apps/shared?refresh=1')); } catch { void shared.refetch(); }
    void qc.invalidateQueries({ queryKey: APPS_WAITING_QUERY });
  };
  // Only invitations from people this account works with are counted (S2).
  const invitations = shared.data?.invitations.filter((i) => i.known).length ?? 0;

  // K1: the rail's dot is checked again when Apps opens; Apps opens on Shared when something from
  // a known person waits (an invitation, or a shared app not installed here), unless he picked a tab.
  useEffect(() => { if (canLaunch) void qc.invalidateQueries({ queryKey: APPS_WAITING_QUERY }); }, [canLaunch, qc]);
  const waiting = qc.getQueryData<AppsWaiting>(APPS_WAITING_QUERY);
  const waitingNow = invitations + (shared.data?.shared.filter((x) => !x.installed).length ?? 0) || (waiting ? waiting.known + waiting.notInstalled : 0);
  useEffect(() => {
    if (!picked.current && waitingNow > 0) setTabState('shared');
  }, [waitingNow]);

  // K8: installs keep running when the sheet closes or he leaves Apps. `InstallFollower` (mounted
  // with the project) does the next step once; what it leaves for this page lands here: a
  // failure in plain words, or the app's page to open (its settings sheet for "I'll fill them in").
  const followed = useSyncExternalStore(subscribeInstallFollow, installFollowVersion);
  useEffect(() => {
    for (const o of takeInstallOutcomes(vault ?? '')) {
      if (o.kind === 'failed') { setNote({ kind: 'installFailed', repo: o.name, why: o.why, retry: o.fullName }); continue; }
      picked.current = true;
      setTabState('mine');
      openPageSlug(o.slug, o.sheet);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [followed, vault]);
  const status = useQuery({
    queryKey: [INSTALL_STATUS_KEY, vault],
    queryFn: () => api.get<InstallStatus>('/apps/install/status'),
    enabled: canLaunch,
    refetchInterval: (q) => (q.state.data?.installs.some((i) => !i.done) ? 1500 : false),
  });
  const runningInstall = (fullName: string) => !!status.data?.installs.some((i) => !i.done && i.fullName.toLowerCase() === fullName.toLowerCase());
  const installedLook = (slug: string) => {
    const a = bySlug(slug);
    return a ? { slug: a.slug, name: a.name, icon: appIconSrc(a, a.vault, canLaunch), update: !!a.source?.available } : null;
  };

  const shelf = (title: string, rows: AppRow[], id: string) => rows.length > 0 && (
    <section className="apps-shelf" aria-labelledby={id}>
      <div className="apps-shelf__head"><h2 id={id}>{title} <span className="apps-shelf__count">{rows.length}</span></h2></div>
      <div className="apps-tiles">
        {rows.map((a) => (
          <AppApiScope key={a.hash} vault={a.vault}>
            <AppTile app={a} vault={a.vault} canLaunch={canLaunch} onOpen={() => openPage(a.hash)} onChanged={refresh} />
          </AppApiScope>
        ))}
      </div>
    </section>
  );

  return (
    <div className={`apps-page${newShell ? ' apps-page--ns' : ''}`}>
      {newShell ? (
        <PageBar flush title={t('nav.apps')}><span className="apps-page__mac">{t('store.allOnMac')}</span></PageBar>
      ) : (
        <header className="apps-page__head">
          <h1 className="page-title">{t('nav.apps')}</h1>
          <p className="apps-page__lede">{t('apps.lede')}</p>
        </header>
      )}
      {canLaunch && (
        <div className="apps-tabs">
          <div className="agents-switch" role="tablist" aria-label={t('nav.apps')}>
            <button type="button" role="tab" aria-selected={tab === 'mine'} className={`agents-switch-opt${tab === 'mine' ? ' agents-switch-opt--on' : ''}`} onClick={() => setTab('mine')}>{t('store.tab.mine')}</button>
            <button type="button" role="tab" aria-selected={tab === 'shared'} className={`agents-switch-opt${tab === 'shared' ? ' agents-switch-opt--on' : ''}`} onClick={() => setTab('shared')}>
              {t('store.tab.shared')}
              {invitations > 0 && <span className="apps-tabs__count" aria-label={t('store.tab.pending').replace('{n}', String(invitations))}>{invitations}</span>}
            </button>
          </div>
          <button type="button" className="share-link apps-tabs__act" onClick={() => setInstallRef('')}>{t('store.fromLink')}</button>
        </div>
      )}
      {note && (
        <p className="app-card__note app-card__note--warn" role="status">
          {t(`apps.install.${note.kind}`).replace('{repo}', note.repo).replace('{why}', note.why ?? '')}{' '}
          {note.kind === 'signIn' && <><GitHubReconnect connect className="share-link" onDone={() => setNote(null)} />{' '}</>}
          {note.retry && <button type="button" className="share-link" onClick={() => { const r = note.retry!; setNote(null); setInstallRef(r); }}>{t('apps.install.retry')}</button>}{' '}
          <button type="button" className="share-link" onClick={() => setNote(null)}>{t('apps.install.dismiss')}</button>
        </p>
      )}
      {tab === 'mine' && (
        <>
          {canLaunch && <SetupLine setup={data?.setup} apps={apps} onChanged={refresh} />}
          {canLaunch && <AppDataNotices apps={apps} onChanged={refresh} />}
          {isLoading && <p className="apps-page__muted">{t('apps.loading')}</p>}
          {error && <p className="error-state">{(error as Error).message}</p>}
          {!isLoading && !error && apps.length === 0 && (
            <section className="apps-empty">
              <h2>{t('apps.empty.title')}</h2>
              <p>{t('apps.empty.body')}</p>
              <button type="button" className="apps-empty__cta" onClick={() => askAgent(bus, '/apps ', { fallback: { vault: vault ?? '', title: t('apps.empty.cta') } })}>{t('apps.empty.cta')}</button>
            </section>
          )}
          {shelf(t('store.madeByYou'), own, 'apps-made-h')}
          {shelf(t('store.fromOthers'), fromOthers, 'apps-others-h')}
          {canLaunch && <TrashList key={`t:${appsKey}`} onChanged={refresh} />}
          {others.length > 0 && (
            <ul className="apps-others" aria-label={t('apps.others.label')}>
              {others.map((o) => {
                // A teammate's app with its data here: Kur when it is shared with this account (K9).
                const kur = o.kind === 'team-data' && canLaunch ? (shared.data?.shared ?? []).find((x) => !x.installed && x.fullName.split('/')[1]?.toLowerCase() === o.slug) : undefined;
                return (
                  <li key={`${o.kind}:${o.slug}`} className="apps-other">
                    <div className="apps-other__text">
                      <span className="apps-other__name">{o.kind === 'orphan-data' ? o.slug : o.title}</span>
                      <span className="apps-other__note">
                        {o.kind === 'team-data' ? t(o.files === 1 ? 'apps.others.teamData.one' : 'apps.others.teamData.other').replace('{n}', String(o.files))
                          : o.kind === 'team-note' ? t('apps.others.teamNote') : t('apps.others.orphan')}
                      </span>
                    </div>
                    {kur ? (
                      <button type="button" className="apps-other__btn" onClick={() => setInstallRef(kur.fullName)}>{t('apps.others.install')}</button>
                    ) : o.kind !== 'orphan-data' && o.knowledgeId ? (
                      <button type="button" className="apps-other__btn" onClick={() => openNote(o.knowledgeId!)}>{t('apps.others.openNote')}</button>
                    ) : o.kind !== 'team-note' ? (
                      <button type="button" className="apps-other__btn" onClick={() => revealData(o.dataPath)}>{t('apps.others.openFolder')}</button>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}
      {tab === 'shared' && canLaunch && (
        <SharedApps
          list={shared.data ?? null}
          err={shared.error ? (shared.error as Error).message : null}
          reconnect={isGitHubReconnectError(shared.error)}
          loading={shared.isLoading}
          installedLook={installedLook}
          onRefresh={() => void refreshShared()}
          installing={runningInstall}
          onInstall={(fullName) => setInstallRef(fullName)}
          onOpen={(slug) => openPageSlug(slug)}
          onAccepted={() => { void refreshShared(); refresh(); }}
        />
      )}
      {/* One loading marker for the page (tek-kenar C1 delta 2): the list, or the shared list on its tab. */}
      {(isLoading || (tab === 'shared' && shared.isLoading)) && <span data-loading="" hidden />}
      {pageApp && (
        <AppApiScope vault={pageApp.vault}>
          <AppPage key={`${pageApp.hash}:${pageOpens}`} app={pageApp} vault={pageApp.vault} canLaunch={canLaunch} initialSheet={pageSheet} onClose={() => { setPage(null); setPageSheet(null); }} onChanged={refresh} />
        </AppApiScope>
      )}
      {canLaunch && installRef !== null && (
        <InstallSheet
          key={installRef}
          initialRef={installRef || undefined}
          running={runningInstall}
          onStarted={({ fullName, ...rest }) => followInstall(vault ?? '', fullName, rest)}
          onClose={() => setInstallRef(null)}
          onFinished={(fullName, error) => { answerInstall(vault ?? '', fullName, error); void status.refetch(); }}
        />
      )}
    </div>
  );
}
