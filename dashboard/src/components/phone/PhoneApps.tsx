import { useQuery } from '@tanstack/react-query';
import { ApiClient } from '../../api/client';
import { useI18n } from '../../context/I18nContext';
import { AppApiScope } from '../../context/VaultContext';
import { foldCase, queryTokens } from '../sleepy/phoneList';
import { AppTile, type AppRow } from '../apps/AppCard';
import { lastKnownQuery } from '../../lib/phoneLastKnown';

/** The Apps a phone tab shows (D18), pure: the chosen projects' Apps, the strip's project only
 *  when one is picked, every word of the search in the name. Orphans are never offered. */
export function phoneAppsOf(apps: readonly AppRow[], o: { projects: readonly string[]; vault: string | null; query: string }): AppRow[] {
  const words = queryTokens(o.query);
  const chosen = new Set(o.projects);
  return apps.filter((a) => !a.orphan
    && chosen.has(a.vault)
    && (o.vault === null || a.vault === o.vault)
    && words.every((w) => foldCase(a.name).includes(w)));
}

/** How often the phone re-reads the Apps list while the tab is on screen. */
const APPS_POLL_MS = 10_000;

/**
 * The phone's Apps tab (pwa-06 `apps`, D18): the Mac's own App tiles in two columns, each wrapped in
 * its project's API scope; the strip filters by project, the header search by name. A tap opens
 * the App on its own address (decision A), ⋯ raises the install sheet. Asleep: the tiles stay,
 * their line says they open when the Mac wakes, and a tap wakes it.
 */
export function PhoneApps({ readVault, projects, vault, query, asleep, onAsleep }: {
  /** The project the list is read through (`GET /api/apps` lists every project's Apps at once). */
  readVault: string;
  projects: readonly string[];
  vault: string | null;
  query: string;
  asleep: boolean;
  onAsleep: () => void;
}) {
  const { t } = useI18n();
  const { data, error, isLoading, refetch } = useQuery({
    queryKey: ['phone-apps', readVault],
    // The last known tiles draw at once; the Mac's answer replaces them (telefon-app-acilis-hiz).
    ...lastKnownQuery(`apps:${readVault}`, () => new ApiClient(readVault).get<{ apps: AppRow[] }>('/apps')),
    enabled: !!readVault,
    refetchInterval: APPS_POLL_MS,
    retry: false,
  });
  if (isLoading || (!data && !error)) {
    return (
      <div className="pg-apps" data-testid="pg-apps-loading" aria-busy="true">
        {[0, 1, 2, 3].map((i) => <div key={i} className="pg-app-skel" aria-hidden="true" />)}
      </div>
    );
  }
  if (!data) {
    return <p className="pg-list-note" role="alert" data-testid="pg-apps-failed">{t('phone.apps.failed').replace('{project}', () => readVault)}</p>;
  }
  const apps = phoneAppsOf(data.apps ?? [], { projects, vault, query });
  if (!apps.length) {
    return (
      <div className="pg-list--empty" data-testid="pg-apps-empty">
        <div className="pg-empty">
          <b>{t('phone.apps.empty')}</b>
          <p>{t('phone.apps.emptyBody')}</p>
        </div>
      </div>
    );
  }
  return (
    <div className="pg-apps" data-testid="pg-apps">
      {apps.map((a) => (
        <AppApiScope key={a.hash} vault={a.vault}>
          <AppTile app={a} vault={a.vault} canLaunch={false} onOpen={() => {}} onChanged={() => void refetch()} glass={{ asleep, onAsleep }} />
        </AppApiScope>
      ))}
    </div>
  );
}
